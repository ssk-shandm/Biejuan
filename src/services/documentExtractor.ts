import type JSZip from 'jszip'
import type { LlmOcrSettings } from '../composables/useLlmSettings'
import { extractDocxDocument, extractPptxDocument, type DocumentImageAsset, type ExtractedDocument } from '../utils/documentAssets'
import { pdfItemsToText } from '../utils/pdfText'
import type { LlmLogger } from './llmClient'

export const SUPPORTED_EXTENSIONS = ['docx', 'pptx', 'pdf', 'xlsx', 'xlsm', 'txt', 'md', 'markdown', 'json', 'csv']

export async function extractDocumentText(
  file: File,
  extension: string,
  imageOffset: number,
  ocr: LlmOcrSettings,
  log: LlmLogger,
): Promise<ExtractedDocument> {
  if (['txt', 'md', 'markdown', 'json', 'csv'].includes(extension)) return { text: await file.text(), images: [] }
  if (extension === 'docx') {
    log('info', '解析 Word 文档（含自动编号、表格和内嵌图片）…')
    return extractDocxDocument(file, imageOffset)
  }
  if (extension === 'pptx') {
    log('info', '解析 PowerPoint 演示文稿（按幻灯片顺序提取文字、表格和图片）…')
    return extractPptxDocument(file, imageOffset)
  }
  if (extension === 'pdf') return { text: await extractPdf(file, ocr, log), images: [] }
  if (extension === 'xlsx' || extension === 'xlsm') return { text: await extractXlsx(file, log), images: [] }
  throw new Error(`不支持的文件格式：.${extension}`)
}

export async function extractPdf(file: File, ocr: LlmOcrSettings, log: LlmLogger): Promise<string> {
  log('info', '加载 PDF.js；缺少文本层的页面将自动 OCR…')
  const [pdfjs, workerModule] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
  pdfjs.GlobalWorkerOptions.workerSrc = workerModule.default
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise
  const pages: string[] = []
  let ocrWorker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>> | null = null
  let lastProgress = -1
  let currentOcrPage = 0
  log('info', `PDF 共 ${pdf.numPages} 页`)
  try {
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber)
      const content = await page.getTextContent()
      let text = pdfItemsToText(content.items)
      if (ocr.enabled && text.replace(/\s/g, '').length < ocr.minTextCharacters) {
        log('warning', `第 ${pageNumber} 页文本层不足，启动 OCR（${ocr.language}）`)
        if (!ocrWorker) {
          const { createWorker, OEM } = await import('tesseract.js')
          ocrWorker = await createWorker(ocr.language, OEM.LSTM_ONLY, {
            logger(message) {
              if (message.status !== 'recognizing text') return
              const progress = Math.floor((message.progress ?? 0) * 100)
              if (progress >= lastProgress + 25 || progress === 100) {
                lastProgress = progress
                log('info', `OCR 第 ${currentOcrPage} 页：${progress}%`)
              }
            },
          })
        }
        currentOcrPage = pageNumber
        lastProgress = -1
        const viewport = page.getViewport({ scale: ocr.scale })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        const context = canvas.getContext('2d')
        if (!context) throw new Error('无法创建 PDF OCR 画布。')
        await page.render({ canvas, canvasContext: context, viewport }).promise
        const result = await ocrWorker.recognize(canvas)
        text = result.data.text.trim()
      }
      pages.push(`--- PDF 第 ${pageNumber} 页 ---\n${text}`)
      log('info', `PDF 进度：${pageNumber}/${pdf.numPages} 页`)
    }
  } finally {
    if (ocrWorker) await ocrWorker.terminate()
  }
  return pages.join('\n\n')
}

export async function extractXlsx(file: File, log: LlmLogger): Promise<string> {
  log('info', '加载 XLSX 工作簿解析器…')
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(await file.arrayBuffer())
  const parser = new DOMParser()
  const workbookXml = await readZipText(zip, 'xl/workbook.xml')
  const relationshipsXml = await readZipText(zip, 'xl/_rels/workbook.xml.rels')
  const sharedEntry = zip.file('xl/sharedStrings.xml')
  const sharedXml = sharedEntry ? await sharedEntry.async('text') : ''
  const workbookDoc = parser.parseFromString(workbookXml, 'application/xml')
  const relationshipsDoc = parser.parseFromString(relationshipsXml, 'application/xml')
  assertValidXml(workbookDoc, 'Excel workbook.xml')
  assertValidXml(relationshipsDoc, 'Excel relationships')
  const relationshipMap = new Map<string, string>()
  for (const relation of Array.from(relationshipsDoc.getElementsByTagName('Relationship'))) {
    const id = relation.getAttribute('Id')
    const target = relation.getAttribute('Target')
    if (id && target) relationshipMap.set(id, normalizeWorksheetPath(target))
  }
  const sharedStrings = sharedXml ? parseSharedStrings(parser, sharedXml) : []
  const sections: string[] = []
  const sheets = Array.from(workbookDoc.getElementsByTagName('sheet'))
  log('info', `Excel 共 ${sheets.length} 个工作表`)
  for (const sheet of sheets) {
    const name = sheet.getAttribute('name') ?? 'Sheet'
    const relationshipId = sheet.getAttribute('r:id') ?? sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')
    const sheetPath = relationshipId ? relationshipMap.get(relationshipId) : undefined
    if (!sheetPath || !zip.file(sheetPath)) {
      log('warning', `跳过无法定位的工作表：${name}`)
      continue
    }
    const rows = parseWorksheetRows(parser, await readZipText(zip, sheetPath), sharedStrings)
    sections.push(`\n--- Excel 工作表：${name} ---\n${rows.join('\n')}`)
    log('info', `工作表 ${name}：${rows.length} 行`)
  }
  return sections.join('\n')
}

export async function readZipText(zip: JSZip, path: string) {
  const entry = zip.file(path)
  if (!entry) throw new Error(`Excel 文件缺少 ${path}`)
  return entry.async('text')
}

export function assertValidXml(document: XMLDocument, label: string) {
  if (document.getElementsByTagName('parsererror').length > 0) throw new Error(`${label} 解析失败`)
}

export function normalizeWorksheetPath(target: string) {
  const normalized = target.replace(/^\//, '')
  return normalized.startsWith('xl/') ? normalized : `xl/${normalized.replace(/^\.\//, '')}`
}

export function parseSharedStrings(parser: DOMParser, xml: string) {
  const document = parser.parseFromString(xml, 'application/xml')
  assertValidXml(document, 'Excel sharedStrings.xml')
  return Array.from(document.getElementsByTagName('si')).map(item =>
    Array.from(item.getElementsByTagName('t')).map(text => text.textContent ?? '').join(''))
}

export function parseWorksheetRows(parser: DOMParser, xml: string, sharedStrings: string[]) {
  const document = parser.parseFromString(xml, 'application/xml')
  assertValidXml(document, 'Excel worksheet')
  return Array.from(document.getElementsByTagName('row')).map(row => {
    const values: string[] = []
    for (const cell of Array.from(row.getElementsByTagName('c'))) {
      const column = spreadsheetColumnIndex(cell.getAttribute('r') ?? '')
      while (values.length < column) values.push('')
      const type = cell.getAttribute('t')
      const raw = cell.getElementsByTagName('v')[0]?.textContent ?? ''
      let value = raw
      if (type === 's') value = sharedStrings[Number(raw)] ?? raw
      else if (type === 'inlineStr') value = Array.from(cell.getElementsByTagName('t')).map(text => text.textContent ?? '').join('')
      else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE'
      values[column] = value.replace(/[\t\r\n]+/g, ' ').trim()
    }
    return values.join('\t').replace(/\t+$/, '')
  })
}

export function spreadsheetColumnIndex(reference: string) {
  const letters = reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase() ?? 'A'
  let value = 0
  for (const character of letters) value = value * 26 + character.charCodeAt(0) - 64
  return Math.max(0, value - 1)
}

export function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1048576) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1048576).toFixed(1)} MB`
}

export function safeImageDirectoryName(value: string) {
  return (value || 'question-bank').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'question-bank'
}

export type { DocumentImageAsset, ExtractedDocument }
