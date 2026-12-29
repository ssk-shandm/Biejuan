const MAX_BODY_BYTES = 12 * 1024
const MAX_TITLE_LENGTH = 80
const MIN_TITLE_LENGTH = 4
const MAX_DESCRIPTION_LENGTH = 2000
const MIN_DESCRIPTION_LENGTH = 10
const MAX_CONTACT_LENGTH = 100
const MAX_DIAGNOSTICS_LENGTH = 3200
const MAX_LINKS = 2
const CHALLENGE_TTL_MS = 5 * 60 * 1000
const IP_WINDOW_MS = 24 * 60 * 60 * 1000
const IP_MIN_INTERVAL_MS = 10 * 60 * 1000
const IP_MAX_PER_DAY = 3
const GLOBAL_MAX_PER_HOUR = 10
const GLOBAL_MAX_PER_DAY = 30
const DEDUP_TTL_SECONDS = 3600
const CATEGORY_LABELS = {
  bug: 'Bug 反馈',
  'ai-converter': 'AI 转换问题',
  suggestion: '功能建议',
}

const encoder = new TextEncoder()

function corsHeaders(request, env) {
  const configured = String(env?.ALLOWED_ORIGINS ?? '*').trim() || '*'
  const origin = request.headers.get('Origin')
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    Vary: 'Origin',
  }
  if (configured === '*') {
    headers['Access-Control-Allow-Origin'] = '*'
  } else {
    const allowed = configured.split(',').map((item) => item.trim()).filter(Boolean)
    if (origin && allowed.includes(origin)) headers['Access-Control-Allow-Origin'] = origin
  }
  return headers
}

function jsonResponse(body, status, request, env, extraHeaders = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...corsHeaders(request, env),
      ...extraHeaders,
    },
  })
}

function fail(message, status, request, env) {
  return jsonResponse({ ok: false, error: message }, status, request, env)
}

function bytesToHex(bytes) {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function sha256Hex(input) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input))
  return bytesToHex(new Uint8Array(digest))
}

function base64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '')
}

async function hmacSignature(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(message))
  return base64Url(new Uint8Array(signature))
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false
  let mismatch = 0
  for (let index = 0; index < a.length; index += 1) {
    mismatch |= a.charCodeAt(index) ^ b.charCodeAt(index)
  }
  return mismatch === 0
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function hourBucketKey(now) {
  return `stats:hour:${Math.floor(now / 3600000)}`
}

export function dayBucketKey(now) {
  return `stats:day:${new Date(now).toISOString().slice(0, 10)}`
}

export async function contentDedupKey(category, title, description) {
  const hash = await sha256Hex(`${category}\n${title}\n${description}`)
  return `dedup:${hash}`
}

async function readCount(kv, key) {
  const value = Number(await kv.get(key))
  return Number.isFinite(value) && value > 0 ? value : 0
}

async function issueChallenge(request, env, now) {
  if (!env?.CHALLENGE_SECRET || !env?.FEEDBACK_KV) {
    return fail('反馈服务尚未完成配置，请稍后再试。', 500, request, env)
  }
  const difficultyRaw = Number(env.POW_DIFFICULTY ?? 4)
  const difficulty = Number.isInteger(difficultyRaw) && difficultyRaw >= 1 && difficultyRaw <= 6 ? difficultyRaw : 4
  const random = crypto.getRandomValues(new Uint8Array(16))
  const challenge = bytesToHex(random)
  const expiresAt = now + CHALLENGE_TTL_MS
  const signature = await hmacSignature(env.CHALLENGE_SECRET, `${challenge}:${expiresAt}:${difficulty}`)
  return jsonResponse({ challenge, expiresAt, difficulty, signature }, 200, request, env)
}

function validatePayloadFields(payload) {
  const category = payload?.category
  if (typeof category !== 'string' || !(category in CATEGORY_LABELS)) return '反馈类型无效。'
  const title = typeof payload.title === 'string' ? payload.title.trim() : ''
  if (title.length < MIN_TITLE_LENGTH || title.length > MAX_TITLE_LENGTH) {
    return `标题长度需在 ${MIN_TITLE_LENGTH} 到 ${MAX_TITLE_LENGTH} 字之间。`
  }
  const description = typeof payload.description === 'string' ? payload.description.trim() : ''
  if (description.length < MIN_DESCRIPTION_LENGTH || description.length > MAX_DESCRIPTION_LENGTH) {
    return `问题描述长度需在 ${MIN_DESCRIPTION_LENGTH} 到 ${MAX_DESCRIPTION_LENGTH} 字之间。`
  }
  const contact = typeof payload.contact === 'string' ? payload.contact.trim() : ''
  if (contact.length > MAX_CONTACT_LENGTH) return `联系方式不能超过 ${MAX_CONTACT_LENGTH} 字。`
  const diagnostics = typeof payload.diagnostics === 'string' ? payload.diagnostics.trim() : ''
  if (diagnostics.length > MAX_DIAGNOSTICS_LENGTH) return '附带诊断信息超过长度限制。'
  if ((description.match(/https?:\/\//gi) ?? []).length > MAX_LINKS) {
    return `问题描述中最多包含 ${MAX_LINKS} 个链接。`
  }
  const appVersion = typeof payload.appVersion === 'string' ? payload.appVersion.trim().slice(0, 40) : ''
  const platform = typeof payload.platform === 'string' ? payload.platform.trim().slice(0, 40) : ''
  return {
    category,
    title,
    description,
    contact,
    diagnostics,
    appVersion,
    platform,
  }
}

async function verifyChallengeProof(payload, env, kv, now) {
  const challenge = typeof payload.challenge === 'string' ? payload.challenge : ''
  const signature = typeof payload.signature === 'string' ? payload.signature : ''
  const nonce = typeof payload.nonce === 'string' ? payload.nonce : ''
  const expiresAt = Number(payload.expiresAt)
  const difficulty = Number(payload.difficulty)
  if (!challenge || !signature || !/^\d{1,12}$/.test(nonce)) return '验证参数无效，请刷新后重试。'
  if (!Number.isFinite(expiresAt) || !Number.isInteger(difficulty) || difficulty < 1 || difficulty > 6) {
    return '验证参数无效，请刷新后重试。'
  }
  if (expiresAt <= now) return '验证已过期，请刷新后重试。'
  const expected = await hmacSignature(env.CHALLENGE_SECRET, `${challenge}:${expiresAt}:${difficulty}`)
  if (!safeEqual(signature, expected)) return '验证签名无效，请刷新后重试。'
  const key = `challenge:${challenge}`
  if (await kv.get(key)) return '该验证已使用或已过期，请刷新后重试。'
  const hash = await sha256Hex(`${challenge}:${nonce}`)
  if (!hash.startsWith('0'.repeat(difficulty))) return '工作量证明校验失败，请重试。'
  const ttlSeconds = Math.max(1, Math.ceil((expiresAt - now) / 1000))
  await kv.put(key, '1', { expirationTtl: ttlSeconds })
  return ''
}

async function checkIpLimit(kv, ip, now) {
  const key = `ip:${ip}`
  let timestamps = []
  try {
    const parsed = JSON.parse((await kv.get(key)) ?? '[]')
    if (Array.isArray(parsed)) {
      timestamps = parsed.filter(
        (value) => typeof value === 'number' && Number.isFinite(value) && value > now - IP_WINDOW_MS && value <= now,
      )
    }
  } catch {
    timestamps = []
  }
  const last = timestamps.length ? Math.max(...timestamps) : 0
  if (last && now - last < IP_MIN_INTERVAL_MS) {
    return { error: '提交过于频繁，同一网络 10 分钟内只能提交 1 条反馈，请稍后再试。' }
  }
  if (timestamps.length >= IP_MAX_PER_DAY) {
    return { error: '同一网络 24 小时内最多提交 3 条反馈，请稍后再试。' }
  }
  return { timestamps }
}

async function checkGlobalLimits(payload, kv, now) {
  const hourKey = hourBucketKey(now)
  const dayKey = dayBucketKey(now)
  if ((await readCount(kv, hourKey)) >= GLOBAL_MAX_PER_HOUR) {
    return '反馈通道当前较繁忙，请稍后再试，或改用 GitHub 预填提交。'
  }
  if ((await readCount(kv, dayKey)) >= GLOBAL_MAX_PER_DAY) {
    return '今日反馈提交量已达上限，请明天再试，或改用 GitHub 预填提交。'
  }
  const dedupKey = await contentDedupKey(payload.category, payload.title, payload.description)
  if (await kv.get(dedupKey)) {
    return '检测到重复提交，请勿重复发送相同内容。'
  }
  return { hourKey, dayKey, dedupKey }
}

function buildEmail(payload, categoryLabel, now) {
  const submittedAt = new Date(now).toISOString()
  const lines = [
    `反馈类型：${categoryLabel}`,
    `标题：${payload.title}`,
    `提交时间：${submittedAt}`,
    `应用版本：${payload.appVersion || '未提供'}`,
    `运行平台：${payload.platform || '未提供'}`,
    `联系方式：${payload.contact || '未提供'}`,
    '',
    '问题描述：',
    payload.description,
  ]
  if (payload.diagnostics) {
    lines.push('', '脱敏诊断信息：', payload.diagnostics)
  }
  const text = lines.join('\n')
  const htmlRows = [
    ['反馈类型', categoryLabel],
    ['标题', payload.title],
    ['提交时间', submittedAt],
    ['应用版本', payload.appVersion || '未提供'],
    ['运行平台', payload.platform || '未提供'],
    ['联系方式', payload.contact || '未提供'],
  ]
    .map(([label, value]) => `<tr><th align="left">${escapeHtml(label)}</th><td>${escapeHtml(value)}</td></tr>`)
    .join('')
  const diagnosticsHtml = payload.diagnostics
    ? `<h3>脱敏诊断信息</h3><pre>${escapeHtml(payload.diagnostics)}</pre>`
    : ''
  const html = `<!doctype html><html><body><h2>别卷用户反馈</h2><table border="1" cellpadding="6" cellspacing="0">${htmlRows}</table><h3>问题描述</h3><pre>${escapeHtml(payload.description)}</pre>${diagnosticsHtml}</body></html>`
  return { text, html }
}

async function sendFeedbackEmail(request, env, payload, categoryLabel, now) {
  const apiKey = String(env?.RESEND_API_KEY ?? '').trim()
  const to = String(env?.FEEDBACK_TO ?? '').trim()
  const from = String(env?.FEEDBACK_FROM ?? '').trim() || 'onboarding@resend.dev'
  if (!apiKey || !to) {
    return { response: fail('反馈服务尚未完成配置，请稍后再试。', 500, request, env) }
  }
  const safeTitle = payload.title.replace(/[\r\n]+/g, ' ').trim()
  const subject = `[别卷反馈][${categoryLabel}] ${safeTitle}`
  const { text, html } = buildEmail(payload, categoryLabel, now)
  let resendResponse
  try {
    resendResponse = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ from, to: [to], subject, text, html }),
    })
  } catch {
    return { response: fail('反馈发送失败，请稍后再试，或改用 GitHub 预填提交。', 502, request, env) }
  }
  if (!resendResponse.ok) {
    return { response: fail('反馈发送失败，请稍后再试，或改用 GitHub 预填提交。', 502, request, env) }
  }
  let id = ''
  try {
    const body = await resendResponse.json()
    if (typeof body?.id === 'string') id = body.id
  } catch {
    id = ''
  }
  return { id }
}

async function handleSubmit(request, env, now) {
  if (!env?.CHALLENGE_SECRET || !env?.FEEDBACK_KV) {
    return fail('反馈服务尚未完成配置，请稍后再试。', 500, request, env)
  }
  let raw
  try {
    raw = await request.text()
  } catch {
    return fail('无法读取提交内容，请重试。', 400, request, env)
  }
  if (encoder.encode(raw).byteLength > MAX_BODY_BYTES) {
    return fail('提交内容超过体积限制。', 400, request, env)
  }
  let payload
  try {
    payload = JSON.parse(raw)
  } catch {
    return fail('提交内容格式无效。', 400, request, env)
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return fail('提交内容格式无效。', 400, request, env)
  }
  const validated = validatePayloadFields(payload)
  if (typeof validated === 'string') return fail(validated, 400, request, env)
  const kv = env.FEEDBACK_KV
  const proofError = await verifyChallengeProof(payload, env, kv, now)
  if (proofError) return fail(proofError, 400, request, env)

  const ip = (request.headers.get('CF-Connecting-IP') ?? '').trim() || 'unknown'
  const ipCheck = await checkIpLimit(kv, ip, now)
  if (ipCheck.error) return fail(ipCheck.error, 429, request, env)
  const globalCheck = await checkGlobalLimits(validated, kv, now)
  if (typeof globalCheck === 'string') return fail(globalCheck, 429, request, env)

  const categoryLabel = CATEGORY_LABELS[validated.category]
  const sent = await sendFeedbackEmail(request, env, validated, categoryLabel, now)
  if (sent.response) return sent.response

  const timestamps = [...ipCheck.timestamps, now]
  await kv.put(`ip:${ip}`, JSON.stringify(timestamps), { expirationTtl: Math.ceil(IP_WINDOW_MS / 1000) })
  await kv.put(globalCheck.hourKey, String((await readCount(kv, globalCheck.hourKey)) + 1), { expirationTtl: 7200 })
  await kv.put(globalCheck.dayKey, String((await readCount(kv, globalCheck.dayKey)) + 1), { expirationTtl: 172800 })
  await kv.put(globalCheck.dedupKey, '1', { expirationTtl: DEDUP_TTL_SECONDS })

  return jsonResponse(
    { ok: true, id: sent.id, message: '反馈已发送，感谢你帮助改进别卷！' },
    200,
    request,
    env,
  )
}

export async function handleFeedbackRequest(request, env = {}) {
  const headers = corsHeaders(request, env)
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers })
  }
  const now = Date.now()
  if (request.method === 'GET') {
    const url = new URL(request.url)
    if (url.searchParams.get('action') === 'challenge') {
      return issueChallenge(request, env, now)
    }
    return fail('不支持的请求。', 400, request, env)
  }
  if (request.method === 'POST') {
    return handleSubmit(request, env, now)
  }
  return fail('不支持的请求方法。', 405, request, env)
}
