import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import * as vue from 'vue'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')

const result = {
  bankName: '后台转换题库',
  questions: [{ number: 1, type: '单选题', question: '题干', answer: 'A' }],
  stats: { answered: 1, questions: 1, answersMatched: 0, dropped: 0, failedRanges: [] },
}

function harness(conversion) {
  const logs = []
  const saves = []
  const toasts = []
  const calls = { frameworkLoads: 0, started: 0 }
  const provider = vue.reactive({
    baseUrl: 'https://api.example.com/provider/v1',
    model: 'test-model',
    apiKey: 'test-key',
    preset: 'custom',
    temperature: 0.2,
    maxOutputTokens: 4096,
    timeoutMs: 60000,
  })
  const modules = {
    vue,
    './useLlmSettings': {
      DEFAULT_LLM_BASE_URL: 'https://api.example.com/v1',
      buildChatCompletionsEndpoint: (baseUrl) => `${baseUrl}/chat/completions`,
      useLlmSettings: () => ({
        provider,
        ocr: {},
        loadLlmProviderSettings: async () => {},
      }),
    },
    './useRuntimeConsole': {
      addRuntimeLog: (level, message) => logs.push({ level, message }),
    },
    './useToast': {
      showGlobalToast: (message, kind) => toasts.push({ message, kind }),
    },
    '../utils/llmFramework': {
      loadLlmFramework: async () => {
        calls.frameworkLoads += 1
        return {
          outputSchema: {},
          framework: { pipeline: [{ id: 'analyze' }] },
          prompts: { analyze: {} },
        }
      },
    },
    '../services/llmClient': {
      createLlmClient: () => ({ endpoint: 'https://api.example.com/provider/v1/chat/completions' }),
    },
    '../services/questionBankConverter': {
      convertDocumentToQuestionBank: async (options) => conversion(options),
    },
    '../services/questionBankValidator': {
      getSchemaValidator: async () => ({}),
      validateQuestionBank: () => {},
    },
    '../services/documentExtractor': {
      SUPPORTED_EXTENSIONS: ['txt'],
      extractDocumentText: async () => ({ text: '示例文档内容', images: [] }),
      formatBytes: () => '10 B',
      safeImageDirectoryName: (name) => name,
    },
    '../services/publicBankWriter': {
      savePublicBank: async (name, directory, content, images) => {
        saves.push({ name, directory, content, images })
        return { warnings: [] }
      },
    },
    '../utils/questionSchema': {
      normalizeQuestionBank: (questions) => questions,
    },
    '../services/siliconFlow': {
      SILICONFLOW_BASE_URL: 'https://api.siliconflow.cn/v1',
      siliconFlowRejection: () => '',
      verifySiliconFlowModel: async () => {},
    },
  }
  const module = { exports: {} }
  const source = read('src/composables/useDocumentConversion.ts')
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      module,
      exports: module.exports,
      AbortController,
      DOMException,
      Error,
      JSON,
      require: (name) => {
        if (!(name in modules)) throw new Error('Unexpected import ' + name)
        return modules[name]
      },
    },
  )
  return { ...module.exports, provider, logs, saves, toasts, calls }
}

test('document conversion state is shared across pages and only cancel aborts the task', async () => {
  let capturedSignal
  let startNext
  const nextStarted = new Promise((resolve) => {
    startNext = resolve
  })
  const h = harness(
    ({ signal }) =>
      new Promise((resolve, reject) => {
        capturedSignal = signal
        startNext()
        signal.addEventListener('abort', () =>
          reject(new DOMException('The operation was aborted.', 'AbortError')),
        )
      }),
  )

  const first = h.useDocumentConversion()
  const second = h.useDocumentConversion()
  await first.ensureConverterReady()
  assert.equal(h.calls.frameworkLoads, 1)
  assert.equal(first.frameworkStatus.value, 'ready')

  // Re-entering the page reuses the initialized framework without reprinting load logs.
  await second.ensureConverterReady()
  assert.equal(h.calls.frameworkLoads, 1)
  assert.equal(h.logs.filter((entry) => entry.message.includes('转换流水线已加载')).length, 1)

  assert.strictEqual(first.sourceFiles, second.sourceFiles)
  assert.strictEqual(first.isConverting, second.isConverting)
  await first.readSourceFiles([{ name: 'notes.txt', size: 10, lastModified: 1 }])
  assert.equal(second.sourceFiles.value[0].name, 'notes.txt')
  assert.equal(second.sourceName.value, 'notes.txt')
  assert.equal(second.sourceText.value, '示例文档内容')

  first.allowRemoteProcessing.value = true
  const pending = first.startConversion(() => {
    h.calls.started += 1
  })
  await nextStarted
  assert.equal(h.calls.started, 1)
  assert.equal(first.isConverting.value, true)
  assert.equal(second.isConverting.value, true)
  assert.equal(capturedSignal.aborted, false)

  // Entering/leaving other pages only reads shared state and must not abort the running task.
  const third = h.useDocumentConversion()
  await third.ensureConverterReady()
  assert.equal(capturedSignal.aborted, false)
  assert.equal(third.isConverting.value, true)

  // Only an explicit user cancel aborts the AbortController.
  third.cancelConversion()
  await pending
  assert.equal(capturedSignal.aborted, true)
  assert.equal(first.isConverting.value, false)
  assert.equal(second.isConverting.value, false)
  assert.ok(h.logs.some((entry) => entry.level === 'warn' && entry.message === '转换已取消。'))
})

test('conversion completes and persists after the original page is gone', async () => {
  let finish
  const finishConversion = new Promise((resolve) => {
    finish = resolve
  })
  let capturedSignal
  const h = harness(async ({ signal }) => {
    capturedSignal = signal
    await finishConversion
    return result
  })

  const page = h.useDocumentConversion()
  await page.ensureConverterReady()
  page.sourceName.value = '资料.txt'
  page.sourceText.value = '资料正文'
  page.allowRemoteProcessing.value = true
  const pending = page.startConversion()
  const terminalPage = h.useDocumentConversion()
  assert.equal(terminalPage.isConverting.value, true)
  finish()
  await pending

  assert.equal(capturedSignal.aborted, false)
  assert.equal(page.isConverting.value, false)
  assert.equal(terminalPage.isConverting.value, false)
  assert.equal(h.saves.length, 1)
  assert.equal(h.saves[0].name, result.bankName)
  assert.match(h.saves[0].content, /"question": "题干"/)
  assert.equal(h.toasts.at(-1).kind, 'success')
})

test('document converter unmount lifecycle never aborts the background conversion', () => {
  const converter = read('src/components/AiDocumentConverter.vue')
  assert.match(converter, /useDocumentConversion\(\)/)
  assert.match(converter, /onMounted\(\(\) => void ensureConverterReady\(\)\)/)
  assert.doesNotMatch(converter, /onBeforeUnmount/)
  assert.doesNotMatch(converter, /abortController|\.abort\(/)
  assert.match(converter, /@drop\.prevent="handleDrop"/)
  assert.match(converter, /event\.dataTransfer\?\.files/)
  assert.match(converter, /data-tour="converter-drop"/)
  const terminal = read('src/components/RuntimeTerminal.vue')
  assert.match(terminal, /useDocumentConversion\(\)/)
  assert.match(terminal, /正在转换…/)
  assert.match(terminal, /取消转换/)
})
