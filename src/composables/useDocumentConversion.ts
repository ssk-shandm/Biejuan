import { computed, ref } from 'vue'
import {
  buildChatCompletionsEndpoint,
  DEFAULT_LLM_BASE_URL,
  useLlmSettings,
} from './useLlmSettings'
import { addRuntimeLog } from './useRuntimeConsole'
import { showGlobalToast } from './useToast'
import { loadLlmFramework, type LoadedLlmFramework } from '../utils/llmFramework'
import type { DocumentImageAsset } from '../utils/documentAssets'
import { createLlmClient, type LlmLogLevel } from '../services/llmClient'
import { convertDocumentToQuestionBank } from '../services/questionBankConverter'
import { getSchemaValidator, validateQuestionBank } from '../services/questionBankValidator'
import {
  SUPPORTED_EXTENSIONS,
  extractDocumentText,
  formatBytes,
  safeImageDirectoryName,
} from '../services/documentExtractor'
import { savePublicBank } from '../services/publicBankWriter'
import { normalizeQuestionBank } from '../utils/questionSchema'
import {
  SILICONFLOW_BASE_URL,
  siliconFlowRejection,
  verifySiliconFlowModel,
} from '../services/siliconFlow'

export type SourceFileState = {
  id: string
  name: string
  status: 'extracting' | 'ready' | 'error'
  message: string
}

const { provider, ocr, loadLlmProviderSettings } = useLlmSettings()

const loadedFramework = ref<LoadedLlmFramework | null>(null)
const frameworkStatus = ref<'loading' | 'ready' | 'error'>('loading')
const frameworkError = ref('')
const bankName = ref('')
const outputBankName = ref('')
const startNumber = ref(1)
const sourceName = ref('')
const sourceExtension = ref('')
const sourceText = ref('')
const sourceFiles = ref<SourceFileState[]>([])
const imageAssets = ref<DocumentImageAsset[]>([])
const outputText = ref('')
const allowRemoteProcessing = ref(false)
const isExtracting = ref(false)
const isConverting = ref(false)

let abortController: AbortController | null = null
let initPromise: Promise<void> | null = null

const modelConfigured = computed(() =>
  Boolean(
    provider.baseUrl.trim() &&
      provider.baseUrl !== DEFAULT_LLM_BASE_URL &&
      provider.model.trim() &&
      provider.apiKey.trim(),
  ),
)

function addTerminalLine(level: LlmLogLevel, text: string) {
  addRuntimeLog(level === 'warning' ? 'warn' : level === 'error' ? 'error' : 'info', text)
}

function truncateDiagnostic(value: string, limit = 2400) {
  const text = value.trim()
  return text.length > limit ? text.slice(0, limit) + '... [truncated]' : text
}

function errorMessage(error: unknown, fallback = 'Unknown error') {
  if (error instanceof DOMException && error.name === 'AbortError') return '转换已取消。'
  if (error instanceof Error && error.message.trim()) return error.message
  if (typeof error === 'string' && error.trim()) return error
  return fallback
}

function errorDiagnostic(error: unknown) {
  if (error instanceof Error) {
    const stack = error.stack?.trim()
    return stack && stack !== error.message
      ? stack
      : error.name
        ? error.name + ': ' + error.message
        : error.message
  }
  if (typeof error === 'string') return error
  try {
    return JSON.stringify(error, null, 2)
  } catch {
    return String(error)
  }
}

function addTerminalError(context: string, error: unknown, details = '') {
  const diagnostic = truncateDiagnostic(errorDiagnostic(error))
  const suffix = details ? '\n' + truncateDiagnostic(details) : ''
  addTerminalLine('error', context + '\n' + diagnostic + suffix)
}

export function ensureConverterReady(): Promise<void> {
  if (initPromise) return initPromise
  if (frameworkStatus.value === 'ready' && loadedFramework.value) return Promise.resolve()
  initPromise = (async () => {
    frameworkStatus.value = 'loading'
    frameworkError.value = ''
    addTerminalLine('command', 'load llm config + public/config/llm/framework.json')
    try {
      await loadLlmProviderSettings()
    } catch (error) {
      addTerminalLine(
        'warning',
        `AI config 读取失败：${error instanceof Error ? error.message : '未知错误'}`,
      )
    }
    try {
      const loaded = await loadLlmFramework()
      loadedFramework.value = loaded
      await getSchemaValidator(loaded.outputSchema)
      frameworkStatus.value = 'ready'
      const steps = (loaded.framework.pipeline ?? [])
        .filter((step) => loaded.prompts[step.id])
        .map((step) => step.id)
      addTerminalLine('success', `转换流水线已加载：${steps.join(' → ')}`)
      addTerminalLine('success', '题库 Schema 已编译')
    } catch (error) {
      frameworkStatus.value = 'error'
      frameworkError.value = errorMessage(
        error,
        'Unable to load built-in conversion config',
      )
      addTerminalError('Framework configuration load failed', error)
      initPromise = null
    }
  })()
  return initPromise
}

export async function readSourceFiles(files: File[]) {
  if (isExtracting.value || isConverting.value) return
  sourceFiles.value = files.map((file, index) => ({
    id: `${index}-${file.name}-${file.lastModified}`,
    name: file.name,
    status: 'extracting' as const,
    message: '等待提取',
  }))
  isExtracting.value = true
  outputText.value = ''
  sourceText.value = ''
  imageAssets.value = []
  addTerminalLine('command', `extract --batch ${files.length}`)
  const sections: string[] = []
  try {
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index]!
      const state = sourceFiles.value[index]!
      const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
      if (!SUPPORTED_EXTENSIONS.includes(extension)) {
        state.status = 'error'
        state.message =
          extension === 'doc' || extension === 'xls' || extension === 'ppt'
            ? '旧版 DOC/XLS/PPT 请先另存为 DOCX/XLSX/PPTX'
            : '不支持的文件格式'
        addTerminalLine('error', `${file.name}：${state.message}`)
        continue
      }
      state.message = '正在提取'
      addTerminalLine('info', `[${index + 1}/${files.length}] ${file.name}（${formatBytes(file.size)}）`)
      try {
        const extracted = await extractDocumentText(
          file,
          extension,
          imageAssets.value.length,
          ocr,
          addTerminalLine,
        )
        const text = extracted.text.trim()
        if (!text) throw new Error('文档中没有提取到可用文本。')
        imageAssets.value.push(...extracted.images)
        sections.push(
          files.length > 1
            ? `===== 文件 ${sections.length + 1}：${file.name} =====\n${text}`
            : text,
        )
        state.status = 'ready'
        state.message = `${text.length.toLocaleString()} 个字符${extracted.images.length ? `，${extracted.images.length} 张图片` : ''}`
        addTerminalLine('success', `${file.name}：${state.message}`)
      } catch (error) {
        state.status = 'error'
        state.message = errorMessage(error, 'File read failed')
        addTerminalError(file.name + ' extraction failed', error)
      }
    }
    sourceText.value = sections.join('\n\n')
    sourceName.value =
      files.length === 1 ? files[0]!.name : `${files[0]!.name} 等 ${files.length} 个文件`
    sourceExtension.value =
      files.length === 1 ? (files[0]!.name.split('.').pop()?.toLowerCase() ?? '') : 'batch'
    if (!sourceText.value) throw new Error('所选文件均未提取到可用内容。')
  } catch (error) {
    addTerminalError('Batch extraction failed', error)
  } finally {
    isExtracting.value = false
  }
}

function imagePathFor(imageId: string, name: string) {
  const asset = imageAssets.value.find((item) => item.id === imageId)
  return `/images/${safeImageDirectoryName(name)}/${asset?.fileName ?? imageId}`
}

export function validateBeforeConvert() {
  if (frameworkStatus.value !== 'ready' || !loadedFramework.value)
    return '内置转换 Prompt 或题库 Schema 尚未就绪。'
  if (!sourceText.value.trim()) return '请先选择并成功提取至少一个文档。'
  if (!modelConfigured.value) return '请先在“AI 模型配置”中填写并保存模型连接。'
  if (!allowRemoteProcessing.value) return '请确认允许将文档文本发送到第三方模型服务。'
  return ''
}

export async function startConversion(onStarted?: () => void) {
  if (isConverting.value || isExtracting.value) return
  const validationError = validateBeforeConvert()
  if (validationError) {
    addTerminalLine('error', validationError)
    showGlobalToast(validationError, 'error', 8000)
    return
  }
  isConverting.value = true
  outputText.value = ''
  abortController = new AbortController()
  const controller = abortController
  const guided = provider.preset === 'siliconflow-guided'
  const connection = {
    baseUrl: provider.baseUrl,
    model: provider.model,
    apiKey: provider.apiKey,
    temperature: Number(provider.temperature),
    maxOutputTokens: Number(provider.maxOutputTokens),
    timeoutMs: Number(provider.timeoutMs),
  }
  let blockedReason = ''
  onStarted?.()
  try {
    if (guided) {
      if (connection.baseUrl !== SILICONFLOW_BASE_URL)
        throw new Error('硅基流动快捷接入只允许官方中国站 API 地址，请重新连接。')
      addTerminalLine('info', '正在检查硅基流动模型可用性和官网价格…')
      await verifySiliconFlowModel(connection.apiKey, connection.model, controller.signal)
    }
    const client = createLlmClient(
      connection,
      addTerminalLine,
      guided
        ? (status) => {
            const reason = siliconFlowRejection(status, connection.model)
            if (reason && !blockedReason) {
              blockedReason = reason
              controller.abort()
            }
          }
        : undefined,
    )
    addTerminalLine(
      'command',
      `convert --model "${connection.model}" --source "${sourceName.value}"`,
    )
    addTerminalLine('info', `接口：${client.endpoint}`)
    const result = await convertDocumentToQuestionBank({
      client,
      framework: loadedFramework.value!,
      validate: validateQuestionBank,
      log: addTerminalLine,
      sourceName: sourceName.value || '手动粘贴内容',
      sourceText: sourceText.value,
      bankName: bankName.value,
      startNumber: Math.max(1, Number(startNumber.value) || 1),
      maxOutputTokens: connection.maxOutputTokens,
      resolveImagePath: imagePathFor,
      signal: controller.signal,
    })
    if (blockedReason || controller.signal.aborted)
      throw new Error(blockedReason || '转换已取消。')
    outputBankName.value = result.bankName
    outputText.value = JSON.stringify(result.questions, null, 2)
    const { stats } = result
    const notes = [`${stats.answered}/${stats.questions} 道题带答案`]
    if (stats.answersMatched) notes.push(`其中 ${stats.answersMatched} 道来自独立答案区`)
    if (stats.dropped) notes.push(`${stats.dropped} 道题未通过校验被丢弃`)
    if (stats.failedRanges.length) notes.push(`第 ${stats.failedRanges.join('、')} 行转换失败`)
    addTerminalLine(
      'success',
      `JSON 汇总完成：${result.questions.length} 道题（${notes.join('，')}）`,
    )
    addTerminalLine('success', 'question-bank.schema.json 严格校验通过。')
    await persistOutput()
    addTerminalLine(
      'success',
      `已保存题库「${outputBankName.value}」到本机题库，返回主页即可选择。`,
    )
    showGlobalToast(`题库转换完成，共输出 ${result.questions.length} 道题。`, 'success')
  } catch (error) {
    if (!blockedReason && controller.signal.aborted) {
      addTerminalLine('warning', '转换已取消。')
      return
    }
    const failure = blockedReason ? new Error(blockedReason) : error
    addTerminalError(
      'Conversion failed',
      failure,
      'Model: ' +
        (connection.model || 'not configured') +
        '\nEndpoint: ' +
        (connection.baseUrl ? buildChatCompletionsEndpoint(connection.baseUrl) : 'not configured'),
    )
    showGlobalToast(
      guided
        ? errorMessage(failure, '硅基流动转换失败，请查看终端日志。')
        : '题库转换失败，请查看终端日志中的详细错误。',
      'error',
      8000,
    )
  } finally {
    isConverting.value = false
    abortController = null
  }
}

export function cancelConversion() {
  abortController?.abort()
}

async function persistOutput() {
  if (!outputText.value) throw new Error('没有可保存的题目')
  const questions = normalizeQuestionBank(JSON.parse(outputText.value), outputBankName.value)
  if (!questions.length) throw new Error('转换结果中没有有效题目，无法保存到本机题库')
  try {
    const saved = await savePublicBank(
      outputBankName.value,
      safeImageDirectoryName(outputBankName.value),
      outputText.value,
      imageAssets.value,
    )
    // 缺答案不阻断保存，但要在终端逐题说明是哪几道题
    for (const warning of saved.warnings) addTerminalLine('warning', warning)
    if (saved.warnings.length)
      addTerminalLine('warning', `以上 ${saved.warnings.length} 处缺少答案，题目已保存，可在题库中补全后使用。`)
  } catch (error) {
    throw new Error(`题目已解析，但保存到本机题库失败：${errorMessage(error)}`)
  }
}

export function useDocumentConversion() {
  return {
    loadedFramework,
    frameworkStatus,
    frameworkError,
    bankName,
    outputBankName,
    startNumber,
    sourceName,
    sourceExtension,
    sourceText,
    sourceFiles,
    imageAssets,
    outputText,
    allowRemoteProcessing,
    isExtracting,
    isConverting,
    modelConfigured,
    ensureConverterReady,
    readSourceFiles,
    validateBeforeConvert,
    startConversion,
    cancelConversion,
  }
}
