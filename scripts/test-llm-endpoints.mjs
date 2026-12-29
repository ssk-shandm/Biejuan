import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import { loadSourceModule } from './lib/ts-loader.mjs'

const require = createRequire(import.meta.url)
const source = readFileSync(new URL('../src/composables/useLlmSettings.ts', import.meta.url), 'utf8')
const compiled = ts.transpileModule(source.replaceAll('import.meta.env.DEV', 'false'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText

function loadModule({ fetch = globalThis.fetch, tauri = false, nativeFetch } = {}) {
  const module = { exports: {} }
  const window = tauri ? { __TAURI_INTERNALS__: {} } : {}
  runInNewContext(compiled, {
    exports: module.exports,
    module,
    require: name => {
      if (name === '@tauri-apps/plugin-http') return { fetch: nativeFetch }
      if (name === '../utils/runtimeEnv') return loadSourceModule('src/utils/runtimeEnv.ts', { window })
      return require(name)
    },
    fetch,
    AbortController,
    DOMException,
    URL,
    window,
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  }, { filename: 'useLlmSettings.cjs' })
  return module.exports
}

test('本地 OpenAI 网关地址可从 /v1、/models 或完整 chat endpoint 推导路由', () => {
  const { buildModelsEndpoint, buildChatCompletionsEndpoint } = loadModule()
  assert.equal(buildModelsEndpoint('http://127.0.0.1:8317/v1'), 'http://127.0.0.1:8317/v1/models')
  assert.equal(buildChatCompletionsEndpoint('http://127.0.0.1:8317/v1'), 'http://127.0.0.1:8317/v1/chat/completions')
  assert.equal(buildModelsEndpoint('http://localhost:8317/v1/chat/completions'), 'http://localhost:8317/v1/models')
  assert.equal(buildChatCompletionsEndpoint('http://localhost:8317/v1/models'), 'http://localhost:8317/v1/chat/completions')
})

test('本地网关只填写主机地址时，模型列表会回退尝试 /v1/models', async () => {
  const requests = []
  const { fetchAvailableModels } = loadModule({
    fetch: async url => {
      requests.push(url)
      if (url === 'http://127.0.0.1:8317/models') return new Response('not found', { status: 404 })
      return new Response(JSON.stringify({ data: [{ id: 'local-model' }] }), { status: 200 })
    },
  })
  assert.deepEqual(Array.from(await fetchAvailableModels('http://127.0.0.1:8317', '')), ['local-model'])
  assert.deepEqual(requests, ['http://127.0.0.1:8317/models', 'http://127.0.0.1:8317/v1/models'])
})

test('模型列表兼容 OpenAI、网关简化数组和 name/model 字段', async () => {
  const responses = [
    { data: [{ id: 'z-model' }, { id: 'a-model' }] },
    { models: [{ name: 'local-model' }] },
    [{ model: 'array-model' }],
  ]
  for (const payload of responses) {
    const requests = []
    const { fetchAvailableModels } = loadModule({
      fetch: async url => {
        requests.push(url)
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'content-type': 'application/json' } })
      },
    })
    const ids = Array.from(await fetchAvailableModels('http://127.0.0.1:8317/v1', ''))
    assert.deepEqual(ids, payload.data ? ['a-model', 'z-model'] : payload.models ? ['local-model'] : ['array-model'])
    assert.equal(requests[0], 'http://127.0.0.1:8317/v1/models')
  }
})

test('模型列表请求携带密钥时使用 Bearer，空密钥不发送空 Authorization', async () => {
  const calls = []
  const { fetchAvailableModels } = loadModule({
    fetch: async (url, options) => {
      calls.push({ url, headers: options?.headers })
      return new Response(JSON.stringify({ data: [{ id: 'gateway-model' }] }), { status: 200 })
    },
  })
  await fetchAvailableModels('http://localhost:8317/v1', '')
  await fetchAvailableModels('http://localhost:8317/v1', 'secret')
  assert.equal(calls[0].headers, undefined)
  assert.equal(calls[1].headers.Authorization, 'Bearer secret')
})

test('Tauri 桌面端通过原生 HTTP 获取模型列表，不再受 WebView CORS 预检限制', async () => {
  const calls = []
  let browserFetchCalls = 0
  const { fetchAvailableModels } = loadModule({
    tauri: true,
    fetch: async () => {
      browserFetchCalls += 1
      throw new Error('browser fetch should not be called')
    },
    nativeFetch: async (url, options) => {
      calls.push({ url, options })
      return new Response(JSON.stringify({ data: [{ id: 'native-model' }] }), { status: 200 })
    },
  })
  assert.deepEqual(Array.from(await fetchAvailableModels('http://127.0.0.1:3425/v1', 'gateway-key')), ['native-model'])
  assert.equal(browserFetchCalls, 0)
  assert.equal(calls[0].url, 'http://127.0.0.1:3425/v1/models')
  assert.equal(calls[0].options.headers.Authorization, 'Bearer gateway-key')
})

test('Tauri 原生 HTTP 保留 redirect: error 语义，不跟随重定向', async () => {
  let nativeOptions
  const { llmFetch } = loadModule({
    tauri: true,
    nativeFetch: async (_url, options) => {
      nativeOptions = options
      return new Response(null, { status: 302, headers: { Location: 'https://other.example/v1/models' } })
    },
  })
  await assert.rejects(
    llmFetch('https://api.example.com/v1/models', { redirect: 'error', headers: { Authorization: 'Bearer secret' } }),
    /Failed to fetch/,
  )
  assert.equal(nativeOptions.maxRedirections, 0)
})

test('三条桌面端 LLM 请求路径使用原生 HTTP 适配，Web 端保持浏览器请求', async () => {
  const { readFileSync } = await import('node:fs')
  const settings = readFileSync(new URL('../src/composables/useLlmSettings.ts', import.meta.url), 'utf8')
  const client = readFileSync(new URL('../src/services/llmClient.ts', import.meta.url), 'utf8')
  const component = readFileSync(new URL('../src/components/settings/CustomApiSection.vue', import.meta.url), 'utf8')
  assert.match(settings, /if \(!isTauriRuntime\(\)\) return fetch\(input, init\)/)
  assert.match(settings, /const response = await llmFetch\(endpoint, \{ headers \}\)/)
  assert.match(client, /const response = await llmFetch\(endpoint, \{/)
  assert.match(component, /const response = await llmFetch\(buildChatCompletionsEndpoint\(baseUrl\), \{/)
})

test('Tauri HTTP 作用域允许带端口的主机，避免 127.0.0.1:3425 被权限拒绝', async () => {
  const { readFileSync } = await import('node:fs')
  const capabilities = JSON.parse(readFileSync(new URL('../src-tauri/capabilities/default.json', import.meta.url), 'utf8'))
  const httpPermission = capabilities.permissions.find(item => item && item.identifier === 'http:default')
  assert.ok(httpPermission)
  const allowed = httpPermission.allow.map(item => item.url)
  // URLPattern 的 hostname wildcard 不带端口时只匹配默认端口；必须显式写 *:*。
  assert.ok(allowed.includes('http://*:*'))
  assert.ok(allowed.includes('https://*:*'))
})
