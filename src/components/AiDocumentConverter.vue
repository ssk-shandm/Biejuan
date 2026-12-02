<template>
  <section
    class="ai-converter"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent="onDragOver"
    @dragleave.prevent="onDragLeave"
    @drop.prevent="handleDrop"
  >
    <div class="panel-card intro-card">
      <div>
        <span class="section-label">统一题库格式</span>
        <h3>文档转换</h3>
        <p>提取 Word、PPT、PDF、Excel 和文本资料后，由 AI 分析文档结构、识别题目与答案区，再经 Schema 校验与自动修复生成题库 JSON。</p>
      </div>
      <button v-if="!modelConfigured" class="secondary-action" type="button" @click="emit('configure')">去配置 AI</button>
    </div>

    <div class="format-strip" aria-label="支持的文档格式">
      <span><b>W</b> Word .docx</span><span><b>S</b> PPT .pptx</span><span><b>P</b> PDF + OCR</span>
      <span><b>X</b> Excel .xlsx</span><span><b>T</b> TXT / MD / CSV</span>
    </div>

    <div class="panel-card">
      <div class="step-heading">
        <span class="step-index">1</span>
        <div><h4>选择原始资料</h4><p>文件先在本地提取文字，点击转换后才发送给已配置的模型服务。</p></div>
      </div>
      <div class="form-grid">
        <label class="field"><span>题库名称</span><input v-model.trim="bankName" type="text" placeholder="留空则由 AI 自动命名" :disabled="isConverting" /></label>
        <label class="field"><span>起始题号</span><input v-model.number="startNumber" type="number" min="1" /></label>
      </div>
      <label
        class="file-picker"
        :class="{ dragging: isDragging, busy: isExtracting }"
        data-tour="converter-drop"
      >
        <input ref="fileInput" multiple type="file" :accept="fileAccept" :disabled="isExtracting || isConverting" @change="handleFileChange" />
        <span class="file-icon">{{ isExtracting ? '…' : '＋' }}</span>
        <span class="file-copy">
          <strong>{{ isExtracting ? '正在提取文档内容…' : sourceName || '选择或拖入文档' }}</strong>
          <small v-if="sourceName && !isExtracting">{{ sourceFormatLabel }} · {{ sourceText.length.toLocaleString() }} 个字符</small>
          <small v-else>DOCX / PPTX / PDF / XLSX / TXT / Markdown / JSON / CSV</small>
        </span>
      </label>
      <p class="format-note">旧版 <code>.doc</code>、<code>.xls</code>、<code>.ppt</code> 请先另存为 DOCX、XLSX、PPTX；扫描 PDF 会自动执行 OCR，首次使用需要下载语言数据。</p>
      <div v-if="sourceFiles.length" class="document-list">
        <div v-for="item in sourceFiles" :key="item.id" class="document-row" :class="item.status">
          <span>{{ item.status === 'ready' ? '✓' : item.status === 'error' ? '!' : '…' }}</span>
          <div><strong>{{ item.name }}</strong><small>{{ item.status === 'error' ? '未能读取，详情见运行终端' : item.message }}</small></div>
        </div>
      </div>
      <label class="privacy-check"><input v-model="allowRemoteProcessing" type="checkbox" :disabled="isConverting" /><span>我确认可以将提取后的文本发送到已配置的第三方模型服务。</span></label>
      <div v-if="provider.preset" class="guided-pricing">
        <button class='secondary-action' type='button' :disabled='isConverting' @click='openPricing'>查看所选模型的官网价格</button>
        <p class='format-note'>开始转换前，应用会自动从官网核实所选模型的输入和输出均免费。查不到价格或模型已收费时，不会发送文档，也不会自动切换模型。</p>
      </div>
      <div class="convert-actions">
        <div class="inline-actions">
          <button class="primary-action" type="button" :disabled="isConverting || isExtracting || frameworkStatus!=='ready'" @click="convertDocument">{{ isConverting ? '正在转换…' : '开始转换为题库 JSON' }}</button>
          <button v-if="isConverting" class="secondary-action" type="button" @click="cancelConversion">取消</button>
        </div>
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import type JSZip from 'jszip'
import { buildChatCompletionsEndpoint, DEFAULT_LLM_BASE_URL, useLlmSettings } from '../composables/useLlmSettings'
import { addRuntimeLog } from '../composables/useRuntimeConsole'
import { showGlobalToast } from '../composables/useToast'
import { loadLlmFramework, type LoadedLlmFramework } from '../utils/llmFramework'
import { extractDocxDocument, extractPptxDocument, type DocumentImageAsset, type ExtractedDocument } from '../utils/documentAssets'
import { pdfItemsToText } from '../utils/pdfText'
import { createLlmClient, type LlmLogLevel } from '../services/llmClient'
import { convertDocumentToQuestionBank, type ValidationResult } from '../services/questionBankConverter'
import { savePublicBank } from '../services/publicBankWriter'
import { normalizeQuestionBank } from '../utils/questionSchema'
import { usePlatform } from '../composables/usePlatform'
import { SILICONFLOW_BASE_URL, siliconFlowRejection, verifySiliconFlowModel } from '../services/siliconFlow'
import { siliconFlowModelPage } from '../config/siliconFlowPricing'
import { openExternalUrl } from '../utils/openExternal'

const emit = defineEmits<{ configure: []; started: [] }>()
type SourceFileState = { id:string; name:string; status:'extracting'|'ready'|'error'; message:string }
type SchemaError = { instancePath?:string; message?:string; keyword?:string }

const SUPPORTED_EXTENSIONS=['docx','pptx','pdf','xlsx','xlsm','txt','md','markdown','json','csv']
// Android WebView 把扩展名转成 MIME 过滤，.md/.xlsm 等无法映射的格式会在系统选择器里变灰；
// Android 上不设过滤，由 readSourceFiles 按扩展名校验
const { isAndroid } = usePlatform()
const fileAccept=computed(()=>isAndroid.value?undefined:SUPPORTED_EXTENSIONS.map(extension=>`.${extension}`).join(','))
const { provider, ocr, loadLlmProviderSettings } = useLlmSettings()
const loadedFramework=ref<LoadedLlmFramework|null>(null)
const frameworkStatus=ref<'loading'|'ready'|'error'>('loading'), frameworkError=ref('')
const bankName=ref(''), outputBankName=ref(''), startNumber=ref(1), sourceName=ref(''), sourceExtension=ref(''), sourceText=ref(''), sourceFiles=ref<SourceFileState[]>([])
const allowRemoteProcessing=ref(false), isDragging=ref(false), isExtracting=ref(false), isConverting=ref(false)
const imageAssets=ref<DocumentImageAsset[]>([])
const outputText=ref('')
const fileInput=ref<HTMLInputElement|null>(null)
let schemaValidator: (((value:unknown)=>boolean)&{errors?:SchemaError[]|null})|null=null
let abortController: AbortController|null=null

const modelConfigured=computed(()=>Boolean(provider.baseUrl.trim()&&provider.baseUrl!==DEFAULT_LLM_BASE_URL&&provider.model.trim()&&provider.apiKey.trim()))
const sourceFormatLabel=computed(()=>({docx:'Word 文档',pptx:'PowerPoint 演示文稿',pdf:'PDF 文档',xlsx:'Excel 工作簿',xlsm:'Excel 工作簿',txt:'纯文本',md:'Markdown',markdown:'Markdown',json:'JSON',csv:'CSV',batch:'多个文件'}[sourceExtension.value]??'文档'))

onMounted(async()=>{
  addTerminalLine('command','load llm config + public/config/llm/framework.json')
  try { await loadLlmProviderSettings() } catch(error) { addTerminalLine('warning',`AI config 读取失败：${error instanceof Error?error.message:'未知错误'}`) }
  try {
    const loaded=await loadLlmFramework()
    loadedFramework.value=loaded
    await getSchemaValidator()
    frameworkStatus.value='ready'
    const steps=(loaded.framework.pipeline??[]).filter(step=>loaded.prompts[step.id]).map(step=>step.id)
    addTerminalLine('success',`转换流水线已加载：${steps.join(' → ')}`)
    addTerminalLine('success','题库 Schema 已编译')
  } catch(error){ frameworkStatus.value='error'; frameworkError.value=errorMessage(error,'Unable to load built-in conversion config'); addTerminalError('Framework configuration load failed',error) }
})
onBeforeUnmount(()=>abortController?.abort())

function addTerminalLine(level:LlmLogLevel,text:string){addRuntimeLog(level==='warning'?'warn':level==='error'?'error':'info',text)}
function truncateDiagnostic(value:string,limit=2400){const text=value.trim();return text.length>limit?text.slice(0,limit)+'... [truncated]':text}
function errorMessage(error:unknown,fallback='Unknown error'){if(error instanceof DOMException&&error.name==='AbortError')return'转换已取消。';if(error instanceof Error&&error.message.trim())return error.message;if(typeof error==='string'&&error.trim())return error;return fallback}
function errorDiagnostic(error:unknown){if(error instanceof Error){const stack=error.stack?.trim();return stack&&stack!==error.message?stack:error.name?error.name+': '+error.message:error.message}if(typeof error==='string')return error;try{return JSON.stringify(error,null,2)}catch{return String(error)}}
function addTerminalError(context:string,error:unknown,details=''){const diagnostic=truncateDiagnostic(errorDiagnostic(error));const suffix=details?'\n'+truncateDiagnostic(details):'';addTerminalLine('error',context+'\n'+diagnostic+suffix)}
async function handleFileChange(event:Event){const files=Array.from((event.target as HTMLInputElement).files??[]);if(files.length)await readSourceFiles(files)}

// ── 拖拽导入 ──
// dragenter / dragleave 会在进入或离开子元素时反复触发，导致高亮闪烁甚至丢失 drop。
// 用计数器记录进入次数，只有计数归零才视为真正离开。
let dragDepth = 0
function onDragEnter(event:DragEvent){event.preventDefault();if(isExtracting.value||isConverting.value)return;dragDepth+=1;isDragging.value=true}
function onDragOver(event:DragEvent){event.preventDefault();if(event.dataTransfer)event.dataTransfer.dropEffect='copy'}
function onDragLeave(event:DragEvent){event.preventDefault();dragDepth=Math.max(0,dragDepth-1);if(dragDepth===0)isDragging.value=false}
async function handleDrop(event:DragEvent){
  event.preventDefault()
  dragDepth=0
  isDragging.value=false
  if(isExtracting.value||isConverting.value)return
  const files=Array.from(event.dataTransfer?.files??[])
  if(!files.length){addTerminalLine('warning','拖入的内容里没有可读取的文件。如果是文件夹或网页链接，请改为直接选择文件。');return}
  await readSourceFiles(files)
}

async function readSourceFiles(files:File[]){
  if(isExtracting.value||isConverting.value)return
  sourceFiles.value=files.map((file,index)=>({id:`${index}-${file.name}-${file.lastModified}`,name:file.name,status:'extracting' as const,message:'等待提取'}))
  isExtracting.value=true;outputText.value='';sourceText.value='';imageAssets.value=[]
  addTerminalLine('command',`extract --batch ${files.length}`)
  const sections:string[]=[]
  try{
    for(let index=0;index<files.length;index+=1){
      const file=files[index]!,state=sourceFiles.value[index]!,extension=file.name.split('.').pop()?.toLowerCase()??''
      if(!SUPPORTED_EXTENSIONS.includes(extension)){
        state.status='error';state.message=extension==='doc'||extension==='xls'||extension==='ppt'?'旧版 DOC/XLS/PPT 请先另存为 DOCX/XLSX/PPTX':'不支持的文件格式'
        addTerminalLine('error',`${file.name}：${state.message}`);continue
      }
      state.message='正在提取';addTerminalLine('info',`[${index+1}/${files.length}] ${file.name}（${formatBytes(file.size)}）`)
      try{
        const extracted=await extractDocumentText(file,extension,imageAssets.value.length)
        const text=extracted.text.trim()
        if(!text)throw new Error('文档中没有提取到可用文本。')
        imageAssets.value.push(...extracted.images)
        sections.push(files.length>1?`===== 文件 ${sections.length+1}：${file.name} =====\n${text}`:text)
        state.status='ready';state.message=`${text.length.toLocaleString()} 个字符${extracted.images.length?`，${extracted.images.length} 张图片`:''}`;addTerminalLine('success',`${file.name}：${state.message}`)
      }catch(error){state.status='error';state.message=errorMessage(error,'File read failed');addTerminalError(file.name+' extraction failed',error)}
    }
    sourceText.value=sections.join('\n\n');sourceName.value=files.length===1?files[0]!.name:`${files[0]!.name} 等 ${files.length} 个文件`;sourceExtension.value=files.length===1?(files[0]!.name.split('.').pop()?.toLowerCase()??''):'batch'
    if(!sourceText.value)throw new Error('所选文件均未提取到可用内容。')
  }catch(error){addTerminalError('Batch extraction failed',error)}
  finally{isExtracting.value=false;if(fileInput.value)fileInput.value.value=''}
}

async function extractDocumentText(file:File,extension:string,imageOffset:number):Promise<ExtractedDocument>{
  if(['txt','md','markdown','json','csv'].includes(extension))return {text:await file.text(),images:[]}
  if(extension==='docx'){
    addTerminalLine('info','解析 Word 文档（含自动编号、表格和内嵌图片）…')
    return extractDocxDocument(file,imageOffset)
  }
  if(extension==='pptx'){
    addTerminalLine('info','解析 PowerPoint 演示文稿（按幻灯片顺序提取文字、表格和图片）…')
    return extractPptxDocument(file,imageOffset)
  }
  if(extension==='pdf')return {text:await extractPdf(file),images:[]}
  if(extension==='xlsx'||extension==='xlsm')return {text:await extractXlsx(file),images:[]}
  throw new Error(`不支持的文件格式：.${extension}`)
}
async function extractPdf(file:File){
  addTerminalLine('info','加载 PDF.js；缺少文本层的页面将自动 OCR…')
  const [pdfjs,workerModule]=await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'),import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')])
  pdfjs.GlobalWorkerOptions.workerSrc=workerModule.default
  const pdf=await pdfjs.getDocument({data:new Uint8Array(await file.arrayBuffer())}).promise,pages:string[]=[]
  let ocrWorker:Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>>|null=null,lastProgress=-1,currentOcrPage=0
  addTerminalLine('info',`PDF 共 ${pdf.numPages} 页`)
  try{
    for(let pageNumber=1;pageNumber<=pdf.numPages;pageNumber+=1){
      const page=await pdf.getPage(pageNumber),content=await page.getTextContent()
      let text=pdfItemsToText(content.items)
      if(ocr.enabled&&text.replace(/\s/g,'').length<ocr.minTextCharacters){
        addTerminalLine('warning',`第 ${pageNumber} 页文本层不足，启动 OCR（${ocr.language}）`)
        if(!ocrWorker){
          const {createWorker,OEM}=await import('tesseract.js')
          ocrWorker=await createWorker(ocr.language,OEM.LSTM_ONLY,{logger(message){
            if(message.status!=='recognizing text')return
            const progress=Math.floor((message.progress??0)*100)
            if(progress>=lastProgress+25||progress===100){lastProgress=progress;addTerminalLine('info',`OCR 第 ${currentOcrPage} 页：${progress}%`)}
          }})
        }
        currentOcrPage=pageNumber;lastProgress=-1
        const viewport=page.getViewport({scale:ocr.scale}),canvas=document.createElement('canvas')
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height)
        const context=canvas.getContext('2d');if(!context)throw new Error('无法创建 PDF OCR 画布。')
        await page.render({canvas,canvasContext:context,viewport}).promise
        const result=await ocrWorker.recognize(canvas);text=result.data.text.trim()
      }
      pages.push(`--- PDF 第 ${pageNumber} 页 ---\n${text}`);addTerminalLine('info',`PDF 进度：${pageNumber}/${pdf.numPages} 页`)
    }
  }finally{if(ocrWorker)await ocrWorker.terminate()}
  return pages.join('\n\n')
}
async function extractXlsx(file:File){
  addTerminalLine('info','加载 XLSX 工作簿解析器…');const {default:JSZip}=await import('jszip');const zip=await JSZip.loadAsync(await file.arrayBuffer()),parser=new DOMParser()
  const workbookXml=await readZipText(zip,'xl/workbook.xml'),relationshipsXml=await readZipText(zip,'xl/_rels/workbook.xml.rels')
  const sharedEntry=zip.file('xl/sharedStrings.xml'),sharedXml=sharedEntry?await sharedEntry.async('text'):''
  const workbookDoc=parser.parseFromString(workbookXml,'application/xml'),relationshipsDoc=parser.parseFromString(relationshipsXml,'application/xml')
  assertValidXml(workbookDoc,'Excel workbook.xml');assertValidXml(relationshipsDoc,'Excel relationships')
  const relationshipMap=new Map<string,string>()
  for(const relation of Array.from(relationshipsDoc.getElementsByTagName('Relationship'))){const id=relation.getAttribute('Id'),target=relation.getAttribute('Target');if(id&&target)relationshipMap.set(id,normalizeWorksheetPath(target))}
  const sharedStrings=sharedXml?parseSharedStrings(parser,sharedXml):[],sections:string[]=[],sheets=Array.from(workbookDoc.getElementsByTagName('sheet'))
  addTerminalLine('info',`Excel 共 ${sheets.length} 个工作表`)
  for(const sheet of sheets){const name=sheet.getAttribute('name')??'Sheet',relationshipId=sheet.getAttribute('r:id')??sheet.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships','id'),sheetPath=relationshipId?relationshipMap.get(relationshipId):undefined
    if(!sheetPath||!zip.file(sheetPath)){addTerminalLine('warning',`跳过无法定位的工作表：${name}`);continue}
    const rows=parseWorksheetRows(parser,await readZipText(zip,sheetPath),sharedStrings);sections.push(`\n--- Excel 工作表：${name} ---\n${rows.join('\n')}`);addTerminalLine('info',`工作表 ${name}：${rows.length} 行`)}
  return sections.join('\n')
}
async function readZipText(zip:JSZip,path:string){const entry=zip.file(path);if(!entry)throw new Error(`Excel 文件缺少 ${path}`);return entry.async('text')}
function assertValidXml(document:XMLDocument,label:string){if(document.getElementsByTagName('parsererror').length>0)throw new Error(`${label} 解析失败`)}
function normalizeWorksheetPath(target:string){const normalized=target.replace(/^\//,'');return normalized.startsWith('xl/')?normalized:`xl/${normalized.replace(/^\.\//,'')}`}
function parseSharedStrings(parser:DOMParser,xml:string){const document=parser.parseFromString(xml,'application/xml');assertValidXml(document,'Excel sharedStrings.xml');return Array.from(document.getElementsByTagName('si')).map(item=>Array.from(item.getElementsByTagName('t')).map(text=>text.textContent??'').join(''))}
function parseWorksheetRows(parser:DOMParser,xml:string,sharedStrings:string[]){
  const document=parser.parseFromString(xml,'application/xml');assertValidXml(document,'Excel worksheet')
  return Array.from(document.getElementsByTagName('row')).map(row=>{const values:string[]=[];for(const cell of Array.from(row.getElementsByTagName('c'))){const column=spreadsheetColumnIndex(cell.getAttribute('r')??'');while(values.length<column)values.push('');const type=cell.getAttribute('t'),raw=cell.getElementsByTagName('v')[0]?.textContent??'';let value=raw;if(type==='s')value=sharedStrings[Number(raw)]??raw;else if(type==='inlineStr')value=Array.from(cell.getElementsByTagName('t')).map(text=>text.textContent??'').join('');else if(type==='b')value=raw==='1'?'TRUE':'FALSE';values[column]=value.replace(/[\t\r\n]+/g,' ').trim()}return values.join('\t').replace(/\t+$/,'')})
}
function spreadsheetColumnIndex(reference:string){const letters=reference.match(/^[A-Z]+/i)?.[0]?.toUpperCase()??'A';let value=0;for(const character of letters)value=value*26+character.charCodeAt(0)-64;return Math.max(0,value-1)}
function formatBytes(bytes:number){if(bytes<1024)return`${bytes} B`;if(bytes<1048576)return`${(bytes/1024).toFixed(1)} KB`;return`${(bytes/1048576).toFixed(1)} MB`}

function safeImageDirectoryName(value:string){return (value||'question-bank').replace(/[\\/:*?"<>|]+/g,'-').replace(/\s+/g,'-').replace(/-+/g,'-').replace(/^-|-$/g,'').slice(0,80)||'question-bank'}
function imagePathFor(imageId:string,name:string){const asset=imageAssets.value.find(item=>item.id===imageId);return `/images/${safeImageDirectoryName(name)}/${asset?.fileName??imageId}`}
async function openPricing() {
  const url = siliconFlowModelPage(provider.model)
  try { await openExternalUrl(url) } catch { showGlobalToast(`请在浏览器访问 ${url}`, 'error', 8000) }
}

function validateBeforeConvert(){if(frameworkStatus.value!=='ready'||!loadedFramework.value)return'内置转换 Prompt 或题库 Schema 尚未就绪。';if(!sourceText.value.trim())return'请先选择并成功提取至少一个文档。';if(!modelConfigured.value)return'请先在“AI 模型配置”中填写并保存模型连接。';if(!allowRemoteProcessing.value)return'请确认允许将文档文本发送到第三方模型服务。';return''}

async function convertDocument(){
  if (isConverting.value || isExtracting.value) return
  const validationError=validateBeforeConvert();if(validationError){addTerminalLine('error',validationError);showGlobalToast(validationError,'error',8000);return}
  isConverting.value=true;outputText.value=''
  abortController=new AbortController()
  const controller=abortController
  const guided=provider.preset === 'siliconflow-guided'
  const connection={baseUrl:provider.baseUrl,model:provider.model,apiKey:provider.apiKey,temperature:Number(provider.temperature),maxOutputTokens:Number(provider.maxOutputTokens),timeoutMs:Number(provider.timeoutMs)}
  let blockedReason = ''
  emit('started')
  try{
    if (guided) {
      if (connection.baseUrl !== SILICONFLOW_BASE_URL) throw new Error('硅基流动快捷接入只允许官方中国站 API 地址，请重新连接。')
      addTerminalLine('info', '正在检查硅基流动模型可用性和官网价格…')
      await verifySiliconFlowModel(connection.apiKey, connection.model, controller.signal)
    }
    const client=createLlmClient(connection,addTerminalLine,guided ? (status) => {
      const reason = siliconFlowRejection(status, connection.model)
      if (reason && !blockedReason) {
        blockedReason = reason
        controller.abort()
      }
    } : undefined)
    addTerminalLine('command',`convert --model "${connection.model}" --source "${sourceName.value}"`);addTerminalLine('info',`接口：${client.endpoint}`)
    const result=await convertDocumentToQuestionBank({
      client,framework:loadedFramework.value!,validate:validateQuestionBank,log:addTerminalLine,
      sourceName:sourceName.value||'手动粘贴内容',sourceText:sourceText.value,bankName:bankName.value,
      startNumber:Math.max(1,Number(startNumber.value)||1),maxOutputTokens:connection.maxOutputTokens,
      resolveImagePath:imagePathFor,signal:controller.signal,
    })
    if (blockedReason || controller.signal.aborted) throw new Error(blockedReason || '转换已取消。')
    outputBankName.value=result.bankName
    outputText.value=JSON.stringify(result.questions,null,2)
    const {stats}=result,notes=[`${stats.answered}/${stats.questions} 道题带答案`]
    if(stats.answersMatched)notes.push(`其中 ${stats.answersMatched} 道来自独立答案区`)
    if(stats.dropped)notes.push(`${stats.dropped} 道题未通过校验被丢弃`)
    if(stats.failedRanges.length)notes.push(`第 ${stats.failedRanges.join('、')} 行转换失败`)
    addTerminalLine('success',`JSON 汇总完成：${result.questions.length} 道题（${notes.join('，')}）`)
    addTerminalLine('success','question-bank.schema.json 严格校验通过。')
    await persistOutput()
    addTerminalLine('success',`已保存题库「${outputBankName.value}」到本机题库，返回主页即可选择。`)
    showGlobalToast(`题库转换完成，共输出 ${result.questions.length} 道题。`,'success')
  }catch(error){
    if (!blockedReason && controller.signal.aborted){addTerminalLine('warning','转换已取消。');return}
    const failure = blockedReason ? new Error(blockedReason) : error
    addTerminalError('Conversion failed',failure,'Model: '+(connection.model||'not configured')+'\nEndpoint: '+(connection.baseUrl?buildChatCompletionsEndpoint(connection.baseUrl):'not configured'))
    showGlobalToast(guided ? errorMessage(failure, '硅基流动转换失败，请查看终端日志。') : '题库转换失败，请查看终端日志中的详细错误。','error',8000)
  }finally{isConverting.value=false;abortController=null}
}
function cancelConversion(){abortController?.abort()}

async function persistOutput(){
  if (!outputText.value) throw new Error('没有可保存的题目')
  const questions = normalizeQuestionBank(JSON.parse(outputText.value), outputBankName.value)
  if (!questions.length) throw new Error('转换结果中没有有效题目，无法保存到本机题库')
  try {
    const saved = await savePublicBank(outputBankName.value, safeImageDirectoryName(outputBankName.value), outputText.value, imageAssets.value)
    // 缺答案不阻断保存，但要在终端逐题说明是哪几道题
    for (const warning of saved.warnings) addTerminalLine('warning', warning)
    if (saved.warnings.length) addTerminalLine('warning', `以上 ${saved.warnings.length} 处缺少答案，题目已保存，可在题库中补全后使用。`)
  } catch (error) {
    throw new Error(`题目已解析，但保存到本机题库失败：${errorMessage(error)}`)
  }
}

async function getSchemaValidator(){
  if(schemaValidator)return schemaValidator
  if(!loadedFramework.value)throw new Error('题库 Schema 尚未加载。')
  const {default:Ajv2020}=await import('ajv/dist/2020')
  const ajv=new Ajv2020({allErrors:true,strict:false})
  schemaValidator=ajv.compile(loadedFramework.value.outputSchema) as unknown as NonNullable<typeof schemaValidator>
  return schemaValidator!
}
async function validateQuestionBank(value:unknown):Promise<ValidationResult>{const validator=await getSchemaValidator(),valid=validator(value);return{valid,errors:valid?'':formatSchemaErrors(validator.errors)}}
function formatSchemaErrors(errors:SchemaError[]|null|undefined){return errors?.length?errors.slice(0,20).map((error,index)=>`${index+1}. ${error.instancePath||'/'} ${error.message||error.keyword||'校验失败'}`).join('\n'):'未知 Schema 错误'}
</script>

<style scoped>
.ai-converter {
  display: grid;
  gap: 18px;
}

.panel-card {
  min-width: 0;
  padding: 22px;
  border: 1px solid var(--color-border-container);
  border-radius: 12px;
  background: var(--color-bg-container);
  box-shadow: 0 5px 18px rgba(0, 0, 0, .04);
}

.intro-card,
.convert-actions {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
}

.section-label {
  display: inline-block;
  color: var(--color-accent);
  font-size: .72rem;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}

h3,
h4,
p {
  margin-top: 0;
}

.intro-card h3 {
  margin: 7px 0 6px;
  color: var(--color-text-primary);
}

.intro-card p,
.step-heading p {
  max-width: 720px;
  margin-bottom: 0;
  color: var(--color-text-muted);
  line-height: 1.6;
}

.format-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.format-strip span {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  border: 1px solid var(--color-border-divider);
  border-radius: 999px;
  color: var(--color-text-muted);
  font-size: .8rem;
}

.format-strip b {
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  border-radius: 6px;
  color: #fff;
  background: var(--color-accent);
  font-size: .72rem;
}

.step-heading {
  display: flex;
  gap: 12px;
  margin-bottom: 18px;
}

.step-index {
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  background: var(--color-accent);
  font-weight: 700;
}

.step-heading h4 {
  margin: 2px 0 5px;
  color: var(--color-text-primary);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.field {
  display: grid;
  gap: 7px;
  color: var(--color-text-primary);
  font-size: .86rem;
  font-weight: 600;
}

.field small,
.format-note {
  color: var(--color-text-muted);
  font-size: .76rem;
  font-weight: 400;
}

.field input,
.field textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border-container);
  border-radius: 7px;
  padding: 10px 11px;
  color: var(--color-text-primary);
  background: var(--color-bg-base);
  font: inherit;
  line-height: 1.5;
  resize: vertical;
}

.field input:focus,
.field textarea:focus {
  border-color: var(--color-accent);
  outline: 2px solid color-mix(in srgb, var(--color-accent) 20%, transparent);
  outline-offset: 1px;
}

.source-field {
  margin-top: 16px;
}

.file-picker {
  display: flex;
  align-items: center;
  gap: 13px;
  margin-top: 16px;
  padding: 17px;
  border: 1px dashed var(--color-border-container);
  border-radius: 9px;
  color: var(--color-text-primary);
  background: var(--color-bg-base);
  cursor: pointer;
  transition: border-color .18s ease, background .18s ease;
}

.file-picker:hover,
.file-picker.dragging {
  border-color: var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 6%, var(--color-bg-base));
}

.file-picker.busy {
  cursor: wait;
}

.file-picker input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
}

.file-icon {
  display: grid;
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 10px;
  color: var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 13%, transparent);
  font-size: 1.2rem;
}

.file-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.file-copy strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-copy small {
  color: var(--color-text-muted);
}

.format-note {
  margin: 10px 0 0;
}

.format-note code {
  font-family: Consolas, 'Courier New', monospace;
}

.document-list { display:grid; gap:7px; margin-top:14px; }
.document-row { display:flex; align-items:center; gap:10px; padding:9px 11px; border:1px solid var(--color-border-divider); border-radius:8px; background:var(--color-bg-base); }
.document-row > span { width:22px; height:22px; display:grid; place-items:center; flex:0 0 auto; border-radius:50%; color:#fff; background:#9ba6b2; font-size:.72rem; }
.document-row.ready > span { background:#27ae60; }
.document-row.error > span { background:#e06c75; }
.document-row > div { display:grid; gap:2px; min-width:0; }
.document-row strong { overflow:hidden; color:var(--color-text-primary); font-size:.82rem; text-overflow:ellipsis; white-space:nowrap; }
.document-row small { color:var(--color-text-muted); font-size:.72rem; }
.privacy-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 15px;
  color: var(--color-text-muted);
  font-size: .8rem;
  line-height: 1.5;
}

.privacy-check input {
  margin-top: 3px;
  accent-color: var(--color-accent);
}

.guided-pricing { margin-top: 12px; }

.convert-actions {
  align-items: center;
  margin-top: 16px;
}

.primary-action,
.secondary-action {
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 10px 14px;
  font: inherit;
  cursor: pointer;
}

.primary-action {
  color: #fff;
  background: var(--color-accent);
}

.primary-action:hover:not(:disabled) { filter: brightness(1.06); }
.primary-action:disabled { cursor: not-allowed; opacity: .55; }

.secondary-action {
  border-color: var(--color-border-container);
  color: var(--color-text-primary);
  background: transparent;
}

.inline-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 720px) {
  .intro-card,
  .convert-actions {
    flex-direction: column;
  }

  .form-grid {
    grid-template-columns: 1fr;
  }

  .convert-actions {
    align-items: stretch;
  }
}
</style>
