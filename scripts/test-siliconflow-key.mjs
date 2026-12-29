import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const invalidKeyMessage = '请粘贴在硅基流动中国站创建的完整 API Key。'

function loadSiliconFlow({ llmFetch }) {
  const calls = []
  const module = { exports: {} }
  const source = read('src/services/siliconFlow.ts')
  runInNewContext(
    ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText,
    {
      module,
      exports: module.exports,
      AbortController,
      Error,
      TypeError,
      Date,
      Map,
      Set,
      Promise,
      JSON,
      setTimeout,
      clearTimeout,
      require: (name) => {
        if (name === '@tauri-apps/api/core') {
          return { invoke: async () => '', isTauri: () => false }
        }
        if (name === '../config/siliconFlowPricing') {
          return {
            SILICONFLOW_PRICE_PAGES: [
              { id: 'XingChenAGI/Xing4.0-29B', label: '星辰 Xing4.0-29B', route: 'xing4' },
            ],
          }
        }
        if (name === '../composables/useLlmSettings') {
          return {
            llmFetch: async (url, init) => {
              calls.push({ url, init })
              return llmFetch(url, init)
            },
          }
        }
        throw new Error('Unexpected import ' + name)
      },
    },
  )
  return { ...module.exports, calls }
}

const response = (status, data = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => data,
})

test('normalizeSiliconFlowApiKey accepts legacy and new token formats', () => {
  const { normalizeSiliconFlowApiKey } = loadSiliconFlow({ llmFetch: async () => response(200) })

  assert.equal(normalizeSiliconFlowApiKey('sk-abc123_XYZ-456'), 'sk-abc123_XYZ-456')
  assert.equal(normalizeSiliconFlowApiKey('sf-1234567890'), 'sf-1234567890')
  assert.equal(normalizeSiliconFlowApiKey('ak-1234567890'), 'ak-1234567890')
  assert.equal(normalizeSiliconFlowApiKey('newprefix0123456789'), 'newprefix0123456789')
  assert.equal(normalizeSiliconFlowApiKey('sf.abc:def+ghi=jkl/mno'), 'sf.abc:def+ghi=jkl/mno')
  assert.equal(normalizeSiliconFlowApiKey('a'.repeat(8)), 'a'.repeat(8))
  assert.equal(normalizeSiliconFlowApiKey('a'.repeat(512)), 'a'.repeat(512))
})

test('normalizeSiliconFlowApiKey strips leading Bearer and surrounding whitespace', () => {
  const { normalizeSiliconFlowApiKey } = loadSiliconFlow({ llmFetch: async () => response(200) })

  assert.equal(
    normalizeSiliconFlowApiKey('  Bearer sf-abc.def:ghi+jkl=mno/pqr  '),
    'sf-abc.def:ghi+jkl=mno/pqr',
  )
  assert.equal(normalizeSiliconFlowApiKey('bearer   abcdefgh123'), 'abcdefgh123')
  assert.equal(normalizeSiliconFlowApiKey('\tBEARER sk-abc123_XYZ-456\r\n'), 'sk-abc123_XYZ-456')
})

test('normalizeSiliconFlowApiKey rejects malformed or unsafe keys', () => {
  const { normalizeSiliconFlowApiKey } = loadSiliconFlow({ llmFetch: async () => response(200) })

  for (const invalid of [
    '',
    '   ',
    'short',
    'Bearer   ',
    'a'.repeat(513),
    'abcdefgh ijkl',
    'abcdefgh\r\nX-Injected: 1',
    'sk-中文密钥12345',
  ]) {
    assert.throws(() => normalizeSiliconFlowApiKey(invalid), { message: invalidKeyMessage })
  }
})

test('new-format keys request the model list with cleaned Authorization header', async () => {
  const h = loadSiliconFlow({ llmFetch: async () => response(200, { data: [] }) })

  const candidates = await h.getSiliconFlowCandidates('  Bearer sf-abc.def:ghi+jkl=mno/pqr  ')
  assert.deepEqual(candidates, [])
  assert.equal(h.calls.length, 1)
  const [{ url, init }] = h.calls
  assert.equal(url, 'https://api.siliconflow.cn/v1/models?sub_type=chat')
  assert.equal(init.headers.Authorization, 'Bearer sf-abc.def:ghi+jkl=mno/pqr')
  assert.equal(init.redirect, 'error')
  assert.equal(init.cache, 'no-store')
  assert.equal(init.signal.aborted, false)
})

test('verifySiliconFlowModel uses a new-format key through the same cleaned request', async () => {
  const h = loadSiliconFlow({ llmFetch: async () => response(200, { data: [] }) })

  await assert.rejects(
    h.verifySiliconFlowModel('ak-1234567890', 'XingChenAGI/Xing4.0-29B'),
    { message: '所选模型当前不可用。未发送文档，请回模型设置刷新并重新选择。' },
  )
  assert.equal(h.calls.length, 1)
  assert.equal(h.calls[0].init.headers.Authorization, 'Bearer ak-1234567890')
})

test('invalid keys fail before any network request', async () => {
  const h = loadSiliconFlow({ llmFetch: async () => response(200, { data: [] }) })

  await assert.rejects(h.getSiliconFlowCandidates('Bearer   '), { message: invalidKeyMessage })
  assert.equal(h.calls.length, 0)
})

for (const [status, message] of [
  [401, '密钥无效，请到硅基流动中国站重新复制 API Key。'],
  [403, '账户无权访问，请在硅基流动完成实名认证后重试。'],
  [429, '查询太频繁，请稍后重试。'],
]) {
  test(`SiliconFlow ${status} responses surface clear Chinese errors`, async () => {
    const h = loadSiliconFlow({ llmFetch: async () => response(status) })
    const key = 'sf-new-format-key-123'

    await assert.rejects(h.getSiliconFlowCandidates(key), { message })
    await assert.rejects(h.verifySiliconFlowModel(key, 'XingChenAGI/Xing4.0-29B'), { message })
    assert.equal(h.calls.length, 2)
    assert.equal(h.calls[0].init.headers.Authorization, `Bearer ${key}`)
  })
}
