import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import ts from 'typescript'
import {
  dayBucketKey,
  handleFeedbackRequest,
  hourBucketKey,
} from '../services/feedback-relay/core.mjs'

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const sha256Hex = (value) => createHash('sha256').update(value).digest('hex')

const FEEDBACK_ENDPOINT = 'https://relay.example.invalid/api/biejuan-feedback'
const RATE_LIMIT_KEY = 'exam-feedback-rate-limit'
const CLIENT_LIMITS = {
  minIntervalMs: 10 * 60 * 1000,
  maxPerDay: 3,
  minTitleLength: 4,
  maxTitleLength: 80,
  minBodyLength: 10,
  maxBodyLength: 2000,
}

function createLocalStorage() {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      store.set(String(key), String(value))
    },
    removeItem: (key) => {
      store.delete(key)
    },
    clear: () => {
      store.clear()
    },
  }
}

function createDraft(overrides = {}) {
  return {
    category: 'bug',
    title: '应用启动后白屏',
    description: '双击图标后窗口一直空白，无法选择题库，期待能正常进入主页。',
    contact: '',
    includeDiagnostics: false,
    ...overrides,
  }
}

function loadFeedbackService({ llmFetch = async () => { throw new Error('unexpected fetch') } } = {}) {
  const localStorage = createLocalStorage()
  const modules = {
    '../composables/useLlmSettings': { llmFetch },
    '../composables/useRuntimeConsole': {},
    '../config/appInfo': {
      ISSUES_NEW_URL: 'https://github.com/ssk-shandm/Biejuan/issues/new',
      FEEDBACK_CLIENT_LIMITS: CLIENT_LIMITS,
    },
    '../constants/storageKeys': { FEEDBACK_RATE_LIMIT_KEY: RATE_LIMIT_KEY },
  }
  const module = { exports: {} }
  const compiled = ts.transpileModule(read('src/services/feedbackService.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  runInNewContext(compiled, {
    module,
    exports: module.exports,
    require: (name) => {
      if (name in modules) return modules[name]
      throw new Error('Unexpected import ' + name)
    },
    localStorage,
    crypto: globalThis.crypto,
    TextEncoder,
    URLSearchParams,
    AbortController,
    DOMException,
    navigator: { userAgent: 'BiejuanTest/1.0 (Desktop)' },
    setTimeout,
    clearTimeout,
  })
  return { service: module.exports, localStorage }
}

function createKv() {
  const map = new Map()
  return {
    map,
    async get(key) {
      return map.has(key) ? map.get(key) : null
    },
    async put(key, value) {
      map.set(key, value)
    },
  }
}

function createEnv(overrides = {}) {
  return {
    FEEDBACK_KV: createKv(),
    CHALLENGE_SECRET: 'unit-test-challenge-secret',
    RESEND_API_KEY: 're_unit_test_placeholder',
    FEEDBACK_TO: 'owner@example.com',
    FEEDBACK_FROM: 'onboarding@resend.dev',
    POW_DIFFICULTY: '4',
    ...overrides,
  }
}

function solvePowSync(challenge, difficulty) {
  const prefix = '0'.repeat(difficulty)
  for (let nonce = 0; ; nonce += 1) {
    if (sha256Hex(`${challenge}:${nonce}`).startsWith(prefix)) return String(nonce)
  }
}

async function withMockResend(run) {
  const emails = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    assert.equal(String(url), 'https://api.resend.com/emails')
    emails.push({ headers: init.headers, body: JSON.parse(init.body) })
    return { ok: true, status: 200, json: async () => ({ id: 'email_unit_test' }) }
  }
  try {
    return await run(emails)
  } finally {
    globalThis.fetch = originalFetch
  }
}

async function issueChallenge(env) {
  const response = await handleFeedbackRequest(
    new Request(`${FEEDBACK_ENDPOINT}?action=challenge`, { method: 'GET' }),
    env,
  )
  assert.equal(response.status, 200)
  return response.json()
}

async function buildPayload(env, overrides = {}) {
  const challenge = await issueChallenge(env)
  return {
    category: overrides.category ?? 'bug',
    title: overrides.title ?? '应用启动后白屏',
    description:
      overrides.description ?? '<script>alert(1)</script> 双击图标后窗口一直空白，期待正常进入主页。',
    contact: overrides.contact ?? '',
    diagnostics: overrides.diagnostics ?? '',
    appVersion: '0.2.9',
    platform: '桌面',
    challenge: challenge.challenge,
    expiresAt: challenge.expiresAt,
    difficulty: challenge.difficulty,
    signature: challenge.signature,
    nonce: solvePowSync(challenge.challenge, challenge.difficulty),
  }
}

function submitRequest(payload, ip) {
  return new Request(FEEDBACK_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
    body: JSON.stringify(payload),
  })
}

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  }
}

test('validateFeedbackDraft enforces title, description, contact and link limits', () => {
  const { service } = loadFeedbackService()

  assert.equal(service.validateFeedbackDraft(createDraft()), '')
  assert.match(service.validateFeedbackDraft(createDraft({ title: 'abc' })), /4 到 80/)
  assert.match(service.validateFeedbackDraft(createDraft({ title: '标'.repeat(81) })), /4 到 80/)
  assert.match(service.validateFeedbackDraft(createDraft({ description: '太短了' })), /10 到 2000/)
  assert.match(service.validateFeedbackDraft(createDraft({ description: '长'.repeat(2001) })), /10 到 2000/)
  assert.match(service.validateFeedbackDraft(createDraft({ contact: 'c'.repeat(101) })), /100/)
  assert.match(
    service.validateFeedbackDraft(
      createDraft({
        description: '参考 https://a.example.com https://b.example.com https://c.example.com 三个链接。',
      }),
    ),
    /2 个链接/,
  )
  assert.equal(
    service.validateFeedbackDraft(
      createDraft({ description: '参考 https://a.example.com 与 http://b.example.com 两个链接，其余正常。' }),
    ),
    '',
  )
})

test('client cooldown blocks within 10 minutes and after 3 submissions per day', () => {
  const { service, localStorage } = loadFeedbackService()
  const base = 1_800_000_000_000
  const minute = 60 * 1000
  const day = 24 * 60 * minute

  assert.equal(service.getFeedbackCooldownState(base).allowed, true)
  assert.equal(service.getFeedbackCooldownState(base).remainingToday, 3)

  service.recordFeedbackSubmission(base)
  let state = service.getFeedbackCooldownState(base + minute)
  assert.equal(state.allowed, false)
  assert.equal(state.remainingToday, 2)
  assert.ok(state.retryAfterMs > 0 && state.retryAfterMs <= 10 * minute)
  assert.match(state.reason, /分钟|秒/)
  assert.equal(service.getFeedbackCooldownState(base + 10 * minute - 1000).allowed, false)
  assert.equal(service.getFeedbackCooldownState(base + 10 * minute).allowed, true)
  assert.equal(service.getFeedbackCooldownState(base + 10 * minute).remainingToday, 2)

  service.recordFeedbackSubmission(base + 11 * minute)
  service.recordFeedbackSubmission(base + 22 * minute)
  state = service.getFeedbackCooldownState(base + 23 * minute)
  assert.equal(state.allowed, false)
  assert.equal(state.remainingToday, 0)
  state = service.getFeedbackCooldownState(base + 33 * minute)
  assert.equal(state.allowed, false)
  assert.equal(state.remainingToday, 0)
  assert.match(state.reason, /3 次/)
  assert.ok(state.retryAfterMs > 0)

  // 超过最早一次提交的 24 小时后释放一个名额
  state = service.getFeedbackCooldownState(base + day + 1)
  assert.equal(state.allowed, true)
  assert.equal(state.remainingToday, 1)
  service.recordFeedbackSubmission(base + day + 1)
  const stored = JSON.parse(localStorage.getItem(RATE_LIMIT_KEY))
  assert.equal(stored.length, 3)
  assert.ok(!stored.includes(base), '超过 24 小时的旧记录会在下次提交时清理')
})

test('buildDiagnosticsSummary redacts secrets and caps log count and length', () => {
  const { service } = loadFeedbackService()
  const logs = Array.from({ length: 40 }, (_, index) => ({
    id: index + 1,
    level: index % 3 === 0 ? 'warn' : 'info',
    timestamp: `2026-01-01T00:00:${String(index).padStart(2, '0')}.000Z`,
    message:
      index === 39
        ? `request failed Authorization: Bearer sk-super-secret-token-123456 apiKey=sk-abcdef1234567890 ${'x'.repeat(400)}`
        : `log ${index} ${'y'.repeat(300)}`,
  }))
  const summary = service.buildDiagnosticsSummary('0.2.9', '桌面', logs)

  assert.ok(summary.length <= 2800, '整体不超过 2800 字符')
  assert.ok(summary.includes('0.2.9'))
  assert.ok(summary.includes('桌面'))
  assert.ok(summary.includes('BiejuanTest/1.0'))
  assert.ok(!summary.includes('sk-super-secret-token-123456'))
  assert.ok(!summary.includes('sk-abcdef1234567890'))
  assert.match(summary, /REDACTED/)
  assert.ok(summary.includes('request failed'), '保留最新日志')
  assert.ok(!summary.includes('log 10 '), '超出总长度时丢弃更旧日志')
  for (const line of summary.split('\n')) assert.ok(line.length <= 240, '单行不超过 240 字符')

  const small = service.buildDiagnosticsSummary('0.2.9', 'Web', logs.slice(-2))
  assert.ok(small.includes('log 38'))
  assert.ok(small.includes('request failed'))
})

test('solvePowChallenge finds a nonce whose SHA-256 digest has the leading zeros', async () => {
  const { service } = loadFeedbackService()
  const nonce = await service.solvePowChallenge('feedback-challenge', 3)

  assert.match(nonce, /^\d+$/)
  assert.ok(sha256Hex(`feedback-challenge:${nonce}`).startsWith('000'))

  const controller = new AbortController()
  controller.abort()
  await assert.rejects(service.solvePowChallenge('feedback-challenge', 4, controller.signal), /取消/)
})

test('buildGitHubIssueUrl prefills title, body and labels within URL length', () => {
  const { service } = loadFeedbackService()
  const draft = createDraft({ includeDiagnostics: true })
  const url = service.buildGitHubIssueUrl(draft, '应用版本: 0.2.9')
  const parsed = new URL(url)

  assert.equal(`${parsed.origin}${parsed.pathname}`, 'https://github.com/ssk-shandm/Biejuan/issues/new')
  assert.equal(parsed.searchParams.get('title'), '[Bug 反馈] 应用启动后白屏')
  assert.match(parsed.searchParams.get('labels'), /feedback/)
  const body = parsed.searchParams.get('body')
  assert.ok(body.includes(draft.description))
  assert.ok(body.includes('应用版本: 0.2.9'))

  const longUrl = service.buildGitHubIssueUrl(
    createDraft({ description: '很长的描述内容。'.repeat(400) }),
    '日志行'.repeat(1200),
  )
  assert.ok(longUrl.length <= 3500, 'URL 长度不应超过 3500 字符')
})

test('submitFeedback requests a challenge, solves PoW and records cooldown after success', async () => {
  const calls = []
  const { service, localStorage } = loadFeedbackService({
    llmFetch: async (url, init) => {
      calls.push({ url, init })
      if (url.endsWith('?action=challenge')) {
        return jsonResponse(200, {
          challenge: 'client-challenge',
          expiresAt: Date.now() + 300000,
          difficulty: 1,
          signature: 'signed-challenge',
        })
      }
      return jsonResponse(200, { ok: true, id: 'fb_unit_test', message: '反馈已发送' })
    },
  })

  const result = await service.submitFeedback(createDraft(), {
    version: '0.2.9',
    platform: 'Web',
    logs: [],
    endpoint: 'https://relay.example.invalid/api/biejuan-feedback',
  })

  assert.deepEqual({ ok: result.ok, id: result.id, message: result.message }, { ok: true, id: 'fb_unit_test', message: '反馈已发送' })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://relay.example.invalid/api/biejuan-feedback?action=challenge')
  assert.equal(calls[0].init.method, 'GET')
  assert.equal(calls[0].init.redirect, 'error')
  assert.equal(calls[1].url, 'https://relay.example.invalid/api/biejuan-feedback')
  assert.equal(calls[1].init.method, 'POST')
  const payload = JSON.parse(calls[1].init.body)
  assert.equal(payload.title, '应用启动后白屏')
  assert.equal(payload.diagnostics, '')
  assert.equal(payload.signature, 'signed-challenge')
  assert.ok(sha256Hex(`${payload.challenge}:${payload.nonce}`).startsWith('0'))
  assert.equal(service.getFeedbackCooldownState().allowed, false)
  assert.ok(localStorage.getItem(RATE_LIMIT_KEY))
})

test('submitFeedback surfaces server rate-limit errors without recording cooldown', async () => {
  const { service, localStorage } = loadFeedbackService({
    llmFetch: async (url) => {
      if (url.endsWith('?action=challenge')) {
        return jsonResponse(200, {
          challenge: 'client-challenge-2',
          expiresAt: Date.now() + 300000,
          difficulty: 1,
          signature: 'signed-challenge',
        })
      }
      return jsonResponse(429, { ok: false, error: '提交过于频繁，请稍后再试。' })
    },
  })

  await assert.rejects(
    service.submitFeedback(createDraft(), {
      version: '0.2.9',
      platform: 'Web',
      logs: [],
      endpoint: 'https://relay.example.invalid/api/biejuan-feedback',
    }),
    { message: '提交过于频繁，请稍后再试。' },
  )
  assert.equal(service.getFeedbackCooldownState().allowed, true)
  assert.equal(localStorage.getItem(RATE_LIMIT_KEY), null)
})

test('GET ?action=challenge issues a signed challenge and OPTIONS allows CORS', async () => {
  const env = createEnv()
  const response = await handleFeedbackRequest(
    new Request(`${FEEDBACK_ENDPOINT}?action=challenge`),
    env,
  )

  assert.equal(response.status, 200)
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  const data = await response.json()
  assert.match(data.challenge, /^[0-9a-f]{32}$/)
  assert.equal(data.difficulty, 4)
  assert.ok(data.expiresAt > Date.now())
  assert.equal(typeof data.signature, 'string')
  assert.ok(data.signature.length > 10)

  const preflight = await handleFeedbackRequest(
    new Request(FEEDBACK_ENDPOINT, { method: 'OPTIONS', headers: { Origin: 'https://example.com' } }),
    env,
  )
  assert.equal(preflight.status, 204)
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*')
  assert.match(preflight.headers.get('access-control-allow-methods'), /POST/)
})

test('valid PoW submission sends an escaped Resend email with fixed subject prefix', async () => {
  const env = createEnv()
  await withMockResend(async (emails) => {
    const payload = await buildPayload(env, { diagnostics: '日志行 <b>bold</b>' })
    const response = await handleFeedbackRequest(submitRequest(payload, '203.0.113.1'), env)

    assert.equal(response.status, 200)
    const data = await response.json()
    assert.equal(data.ok, true)
    assert.equal(data.id, 'email_unit_test')
    assert.equal(emails.length, 1)
    const email = emails[0]
    assert.equal(email.headers.Authorization, 'Bearer re_unit_test_placeholder')
    assert.deepEqual(email.body.to, ['owner@example.com'])
    assert.ok(email.body.subject.startsWith('[别卷反馈][Bug 反馈] '))
    assert.ok(email.body.subject.includes('应用启动后白屏'))
    assert.ok(email.body.html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'))
    assert.ok(!email.body.html.includes('<script>alert(1)</script>'))
    assert.ok(email.body.html.includes('&lt;b&gt;bold&lt;/b&gt;'))
    assert.ok(email.body.text.includes('问题描述'))
  })
})

test('incorrect PoW is rejected with 400 and keeps the challenge reusable', async () => {
  const env = createEnv()
  await withMockResend(async (emails) => {
    const payload = await buildPayload(env)
    let wrongNonce = String(Number(payload.nonce) + 1)
    while (sha256Hex(`${payload.challenge}:${wrongNonce}`).startsWith('0'.repeat(payload.difficulty))) {
      wrongNonce = String(Number(wrongNonce) + 1)
    }

    const response = await handleFeedbackRequest(
      submitRequest({ ...payload, nonce: wrongNonce }, '203.0.113.2'),
      env,
    )
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /工作量证明/)
    assert.equal(emails.length, 0)

    const retry = await handleFeedbackRequest(submitRequest(payload, '203.0.113.2'), env)
    assert.equal(retry.status, 200)
    assert.equal(emails.length, 1)
  })
})

test('replaying a consumed challenge is rejected', async () => {
  const env = createEnv()
  await withMockResend(async (emails) => {
    const payload = await buildPayload(env)
    assert.equal((await handleFeedbackRequest(submitRequest(payload, '203.0.113.3'), env)).status, 200)

    const replay = await handleFeedbackRequest(submitRequest(payload, '203.0.113.4'), env)
    assert.equal(replay.status, 400)
    assert.match((await replay.json()).error, /已使用/)
    assert.equal(emails.length, 1)
  })
})

test('same IP is limited to one submission per 10 minutes', async () => {
  const env = createEnv()
  await withMockResend(async (emails) => {
    const first = await buildPayload(env, {
      title: '第一次反馈标题',
      description: '第一次提交的问题描述内容，用于测试单 IP 限流。',
    })
    assert.equal((await handleFeedbackRequest(submitRequest(first, '203.0.113.5'), env)).status, 200)

    const second = await buildPayload(env, {
      title: '第二次反馈标题',
      description: '第二次提交的问题描述内容，用于测试单 IP 限流。',
    })
    const response = await handleFeedbackRequest(submitRequest(second, '203.0.113.5'), env)
    assert.equal(response.status, 429)
    assert.match((await response.json()).error, /10 分钟/)
    assert.equal(emails.length, 1)
  })
})

test('global hourly and daily circuit breakers return 429', async () => {
  const now = Date.now()

  const hourEnv = createEnv()
  hourEnv.FEEDBACK_KV.map.set(hourBucketKey(now), '10')
  hourEnv.FEEDBACK_KV.map.set(hourBucketKey(now + 3600000), '10')
  await withMockResend(async (emails) => {
    const payload = await buildPayload(hourEnv, {
      title: '小时熔断测试标题',
      description: '全站每小时上限触发时应拒绝提交反馈。',
    })
    const response = await handleFeedbackRequest(submitRequest(payload, '203.0.113.6'), hourEnv)
    assert.equal(response.status, 429)
    assert.match((await response.json()).error, /繁忙|稍后/)
    assert.equal(emails.length, 0)
  })

  const dayEnv = createEnv()
  dayEnv.FEEDBACK_KV.map.set(dayBucketKey(now), '30')
  dayEnv.FEEDBACK_KV.map.set(dayBucketKey(now + 86400000), '30')
  await withMockResend(async (emails) => {
    const payload = await buildPayload(dayEnv, {
      title: '每日熔断测试标题',
      description: '全站每日上限触发时应拒绝提交反馈。',
    })
    const response = await handleFeedbackRequest(submitRequest(payload, '203.0.113.7'), dayEnv)
    assert.equal(response.status, 429)
    assert.match((await response.json()).error, /上限|稍后/)
    assert.equal(emails.length, 0)
  })
})

test('duplicate content within an hour is rejected even from another IP', async () => {
  const env = createEnv()
  await withMockResend(async (emails) => {
    const fields = {
      title: '重复内容反馈标题',
      description: '这段完全相同的描述会被再次提交用于去重校验。',
    }
    const first = await buildPayload(env, fields)
    assert.equal((await handleFeedbackRequest(submitRequest(first, '203.0.113.8'), env)).status, 200)

    const second = await buildPayload(env, fields)
    const response = await handleFeedbackRequest(submitRequest(second, '203.0.113.9'), env)
    assert.equal(response.status, 429)
    assert.match((await response.json()).error, /重复/)
    assert.equal(emails.length, 1)
  })
})

test('too many links and oversized bodies are rejected with 400', async () => {
  const env = createEnv()
  const linksPayload = await buildPayload(env, {
    title: '链接数量超过限制',
    description: '参考 https://a.example.com https://b.example.com https://c.example.com 三个链接。',
  })
  const linksResponse = await handleFeedbackRequest(submitRequest(linksPayload, '203.0.113.20'), env)
  assert.equal(linksResponse.status, 400)
  assert.match((await linksResponse.json()).error, /链接/)

  const largeBody = JSON.stringify({ category: 'bug', title: '体积超限测试', description: 'x'.repeat(13 * 1024) })
  const sizeResponse = await handleFeedbackRequest(
    new Request(FEEDBACK_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.21' },
      body: largeBody,
    }),
    env,
  )
  assert.equal(sizeResponse.status, 400)
  assert.match((await sizeResponse.json()).error, /体积/)
})

test('feedback sources keep the endpoint configurable and exclude the rate-limit key from learning backups', () => {
  const storageKeys = read('src/constants/storageKeys.ts')
  assert.match(storageKeys, /export const FEEDBACK_RATE_LIMIT_KEY = '[^']+'/)
  const learningKeys = /LEARNING_STORAGE_KEYS[^=]*=\s*\[([\s\S]*?)\]/.exec(storageKeys)
  assert.ok(learningKeys, '未找到 LEARNING_STORAGE_KEYS')
  assert.ok(!learningKeys[1].includes('FEEDBACK_RATE_LIMIT_KEY'))

  const appInfo = read('src/config/appInfo.ts')
  assert.match(appInfo, /export const DEFAULT_FEEDBACK_ENDPOINT = 'https:\/\/ssk-shandm\.pages\.dev\/api\/biejuan-feedback'/)
  assert.match(appInfo, /export const FEEDBACK_ENDPOINT/)
  assert.match(appInfo, /import\.meta\.env\?\.VITE_FEEDBACK_ENDPOINT \?\? DEFAULT_FEEDBACK_ENDPOINT/)
  assert.match(appInfo, /VITE_FEEDBACK_ENDPOINT/)
  assert.match(appInfo, /export const ISSUES_NEW_URL/)

  const tourSection = read('src/components/settings/SettingsTourSection.vue')
  assert.match(tourSection, /<QuickFeedbackCard \/>/)
  assert.match(tourSection, /data-tour="tour-entry"/)
  const card = read('src/components/settings/QuickFeedbackCard.vue')
  assert.match(card, /在 GitHub 打开预填模板/)
  assert.match(card, /复制反馈内容/)
  assert.match(card, /includeDiagnostics = ref\(false\)/)

  const relaySources = [
    'src/config/appInfo.ts',
    'src/services/feedbackService.ts',
    'src/components/settings/QuickFeedbackCard.vue',
    'services/feedback-relay/core.mjs',
    'services/feedback-relay/worker.mjs',
    'services/feedback-relay/pages-function.mjs',
    'services/feedback-relay/README.md',
    'services/feedback-relay/wrangler.toml.example',
  ]
    .map(read)
    .join('\n')
  assert.doesNotMatch(relaySources, /[A-Za-z0-9._%+-]+@(?:qq|gmail|outlook|163|126)\.com/i)
  assert.doesNotMatch(relaySources, /re_[A-Za-z0-9]{16,}/)
})
