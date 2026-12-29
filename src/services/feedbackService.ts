import { llmFetch } from '../composables/useLlmSettings'
import type { RuntimeLogEntry } from '../composables/useRuntimeConsole'
import { FEEDBACK_CLIENT_LIMITS, ISSUES_NEW_URL } from '../config/appInfo'
import { FEEDBACK_RATE_LIMIT_KEY } from '../constants/storageKeys'

export type FeedbackCategory = 'bug' | 'ai-converter' | 'suggestion'

export interface FeedbackDraft {
  category: FeedbackCategory
  title: string
  description: string
  contact?: string
  includeDiagnostics: boolean
}

export type FeedbackSubmitResult = { ok: true; id: string; message: string }

export interface FeedbackCooldownState {
  allowed: boolean
  reason: string
  retryAfterMs: number
  remainingToday: number
}

export interface FeedbackSubmitMeta {
  version: string
  platform: string
  logs: RuntimeLogEntry[]
  endpoint?: string
  signal?: AbortSignal
  onProgress?: (phase: 'validating' | 'sending') => void
}

const DAY_MS = 24 * 60 * 60 * 1000
const MAX_CONTACT_LENGTH = 100
const MAX_LINKS = 2
const DIAGNOSTIC_LOG_LIMIT = 30
const DIAGNOSTIC_LINE_LIMIT = 240
const DIAGNOSTIC_TOTAL_LIMIT = 2800
const MAX_ISSUE_URL_LENGTH = 3500
const POW_YIELD_INTERVAL = 500

export const FEEDBACK_CATEGORY_LABELS: Record<FeedbackCategory, string> = {
  bug: 'Bug 反馈',
  'ai-converter': 'AI 转换问题',
  suggestion: '功能建议',
}

export function validateFeedbackDraft(draft: FeedbackDraft): string {
  const title = draft.title.trim()
  const description = draft.description.trim()
  const contact = (draft.contact ?? '').trim()
  const limits = FEEDBACK_CLIENT_LIMITS
  if (title.length < limits.minTitleLength || title.length > limits.maxTitleLength) {
    return `标题长度需在 ${limits.minTitleLength} 到 ${limits.maxTitleLength} 字之间。`
  }
  if (description.length < limits.minBodyLength || description.length > limits.maxBodyLength) {
    return `问题描述长度需在 ${limits.minBodyLength} 到 ${limits.maxBodyLength} 字之间。`
  }
  if (contact.length > MAX_CONTACT_LENGTH) return `联系方式不能超过 ${MAX_CONTACT_LENGTH} 字。`
  if ((description.match(/https?:\/\//gi) ?? []).length > MAX_LINKS) {
    return `问题描述中最多包含 ${MAX_LINKS} 个链接。`
  }
  return ''
}

function readSubmissionTimestamps(now: number): number[] {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(FEEDBACK_RATE_LIMIT_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (value): value is number =>
        typeof value === 'number' && Number.isFinite(value) && value > now - DAY_MS && value <= now,
    )
  } catch {
    return []
  }
}

function writeSubmissionTimestamps(timestamps: number[]) {
  if (typeof localStorage === 'undefined') return
  try {
    localStorage.setItem(FEEDBACK_RATE_LIMIT_KEY, JSON.stringify(timestamps))
  } catch {
    // 存储不可用时只影响本地冷却，不阻断反馈流程。
  }
}

export function formatWaitDuration(ms: number): string {
  const totalSeconds = Math.max(1, Math.ceil(ms / 1000))
  if (totalSeconds < 60) return `${totalSeconds} 秒`
  const totalMinutes = Math.ceil(totalSeconds / 60)
  if (totalMinutes < 60) return `${totalMinutes} 分钟`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return minutes ? `${hours} 小时 ${minutes} 分钟` : `${hours} 小时`
}

export function getFeedbackCooldownState(now = Date.now()): FeedbackCooldownState {
  const limits = FEEDBACK_CLIENT_LIMITS
  const timestamps = readSubmissionTimestamps(now)
  const remainingToday = Math.max(0, limits.maxPerDay - timestamps.length)
  if (!timestamps.length) {
    return { allowed: true, reason: '', retryAfterMs: 0, remainingToday }
  }
  const lastSubmittedAt = Math.max(...timestamps)
  const intervalRemaining = limits.minIntervalMs - (now - lastSubmittedAt)
  if (intervalRemaining > 0) {
    return {
      allowed: false,
      reason: `提交过于频繁，请在 ${formatWaitDuration(intervalRemaining)} 后再试。`,
      retryAfterMs: intervalRemaining,
      remainingToday,
    }
  }
  if (timestamps.length >= limits.maxPerDay) {
    const dayRemaining = Math.min(...timestamps) + DAY_MS - now
    return {
      allowed: false,
      reason: `今天已提交 ${limits.maxPerDay} 次反馈，请在 ${formatWaitDuration(Math.max(1, dayRemaining))} 后再试。`,
      retryAfterMs: Math.max(1, dayRemaining),
      remainingToday: 0,
    }
  }
  return { allowed: true, reason: '', retryAfterMs: 0, remainingToday }
}

export function recordFeedbackSubmission(now = Date.now()) {
  const timestamps = readSubmissionTimestamps(now)
  timestamps.push(now)
  writeSubmissionTimestamps(timestamps)
}

const SENSITIVE_VALUE_PATTERN =
  /((?:api[-_ ]?key|authorization|access[-_ ]?token|refresh[-_ ]?token|password|secret|token)\s*[:=]\s*)([^\s,;}]+)/gi

function redactSensitiveText(value: string): string {
  return value
    .replace(/(bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(SENSITIVE_VALUE_PATTERN, '$1[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9._:-]{8,}\b/g, '[REDACTED]')
}

export function buildDiagnosticsSummary(
  version: string,
  platform: string,
  logs: RuntimeLogEntry[],
): string {
  const userAgent =
    typeof navigator === 'undefined'
      ? 'unknown'
      : redactSensitiveText(navigator.userAgent).replace(/\s+/g, ' ').trim().slice(0, 200) ||
        'unknown'
  const header = [
    `应用版本: ${redactSensitiveText(version)}`,
    `运行平台: ${redactSensitiveText(platform)}`,
    `UserAgent: ${userAgent}`,
  ].join('\n')
  const lines = logs.slice(-DIAGNOSTIC_LOG_LIMIT).map((entry) => {
    const raw = `[${entry.timestamp}] [${entry.level}] ${entry.message}`
    const cleaned = redactSensitiveText(raw).replace(/\s+/g, ' ').trim()
    return cleaned.length > DIAGNOSTIC_LINE_LIMIT
      ? `${cleaned.slice(0, DIAGNOSTIC_LINE_LIMIT - 1)}…`
      : cleaned
  })
  const heading = '最近运行日志:'
  let summary = [header, '', heading, ...lines].join('\n')
  if (summary.length <= DIAGNOSTIC_TOTAL_LIMIT) return summary
  // 超出总长度时优先保留最新日志，避免截断后丢掉最近一次出错信息。
  const kept: string[] = []
  let used = [header, '', heading].join('\n').length
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index]!
    if (used + 1 + line.length > DIAGNOSTIC_TOTAL_LIMIT) break
    kept.unshift(line)
    used += 1 + line.length
  }
  summary = [header, '', heading, ...kept].join('\n')
  return summary.slice(0, DIAGNOSTIC_TOTAL_LIMIT)
}

function abortError(): Error {
  if (typeof DOMException !== 'undefined') {
    return new DOMException('反馈提交已取消。', 'AbortError')
  }
  const error = new Error('反馈提交已取消。')
  error.name = 'AbortError'
  return error
}

export async function solvePowChallenge(
  challenge: string,
  difficulty = 4,
  signal?: AbortSignal,
): Promise<string> {
  const zeros = '0'.repeat(Math.max(0, Math.floor(difficulty)))
  for (let nonce = 0; ; nonce += 1) {
    if (signal?.aborted) throw abortError()
    if (nonce > 0 && nonce % POW_YIELD_INTERVAL === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (signal?.aborted) throw abortError()
    }
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`${challenge}:${nonce}`),
    )
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
    if (hash.startsWith(zeros)) return String(nonce)
  }
}

async function readErrorPayload(response: Response): Promise<string> {
  try {
    const payload: unknown = await response.json()
    if (payload && typeof payload === 'object') {
      const record = payload as { error?: unknown; message?: unknown }
      const text = typeof record.error === 'string' ? record.error : record.message
      if (typeof text === 'string' && text.trim()) return text.trim()
    }
  } catch {
    // 响应不是 JSON 时使用默认提示。
  }
  return ''
}

function fallbackMessageForStatus(status: number): string {
  if (status === 429) return '提交过于频繁或反馈通道繁忙，请稍后再试，或改用 GitHub 预填提交。'
  if (status === 400) return '反馈内容未通过校验，请检查后重试，或改用 GitHub 预填提交。'
  if (status >= 500) return '反馈服务暂时不可用，请稍后再试，或改用 GitHub 预填提交。'
  return '反馈提交失败，请稍后再试，或改用 GitHub 预填提交。'
}

export async function submitFeedback(
  draft: FeedbackDraft,
  meta: FeedbackSubmitMeta,
): Promise<FeedbackSubmitResult> {
  const endpoint = (meta.endpoint ?? '').trim()
  if (!endpoint) {
    throw new Error('当前未配置在线反馈服务，请改用 GitHub 预填模板或复制反馈内容。')
  }
  const validationError = validateFeedbackDraft(draft)
  if (validationError) throw new Error(validationError)
  const cooldown = getFeedbackCooldownState()
  if (!cooldown.allowed) throw new Error(cooldown.reason)

  const signal = meta.signal
  meta.onProgress?.('validating')

  let challengeResponse: Response
  try {
    challengeResponse = await llmFetch(`${endpoint}?action=challenge`, {
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      signal,
    })
  } catch {
    if (signal?.aborted) throw abortError()
    throw new Error('无法连接反馈服务，请检查网络后重试，或改用 GitHub 预填提交。')
  }
  if (!challengeResponse.ok) throw new Error(fallbackMessageForStatus(challengeResponse.status))
  let challengePayload: Record<string, unknown>
  try {
    challengePayload = (await challengeResponse.json()) as Record<string, unknown>
  } catch {
    throw new Error('反馈服务返回了无效的校验参数，请稍后重试或改用 GitHub 提交。')
  }
  const challenge = typeof challengePayload.challenge === 'string' ? challengePayload.challenge : ''
  const expiresAt = Number(challengePayload.expiresAt)
  const difficulty = Number(challengePayload.difficulty)
  const signature = typeof challengePayload.signature === 'string' ? challengePayload.signature : ''
  if (!challenge || !Number.isFinite(expiresAt) || !Number.isFinite(difficulty) || !signature) {
    throw new Error('反馈服务返回了无效的校验参数，请稍后重试或改用 GitHub 提交。')
  }

  const nonce = await solvePowChallenge(challenge, difficulty, signal)

  meta.onProgress?.('sending')
  const diagnostics = draft.includeDiagnostics
    ? buildDiagnosticsSummary(meta.version, meta.platform, meta.logs)
    : ''
  const payload = {
    category: draft.category,
    title: draft.title.trim(),
    description: draft.description.trim(),
    contact: (draft.contact ?? '').trim(),
    diagnostics,
    appVersion: meta.version,
    platform: meta.platform,
    challenge,
    expiresAt,
    difficulty,
    signature,
    nonce,
  }

  let response: Response
  try {
    response = await llmFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      cache: 'no-store',
      redirect: 'error',
      signal,
    })
  } catch {
    if (signal?.aborted) throw abortError()
    throw new Error('无法连接反馈服务，请检查网络后重试，或改用 GitHub 预填提交。')
  }
  if (!response.ok) {
    const serverMessage = await readErrorPayload(response)
    throw new Error(serverMessage || fallbackMessageForStatus(response.status))
  }
  let result: { ok?: unknown; id?: unknown; message?: unknown }
  try {
    result = (await response.json()) as { ok?: unknown; id?: unknown; message?: unknown }
  } catch {
    throw new Error('反馈服务返回了无效的响应，请稍后重试或改用 GitHub 提交。')
  }
  recordFeedbackSubmission()
  return {
    ok: true,
    id: typeof result.id === 'string' ? result.id : '',
    message:
      typeof result.message === 'string' && result.message.trim()
        ? result.message.trim()
        : '反馈已提交，感谢你的反馈！',
  }
}

export function buildGitHubIssueUrl(draft: FeedbackDraft, diagnostics: string): string {
  const label = FEEDBACK_CATEGORY_LABELS[draft.category]
  const title = `[${label}] ${draft.title.trim()}`.trim()
  const sections = [
    `### 反馈类型\n${label}`,
    `### 问题描述\n${draft.description.trim()}`,
  ]
  const contact = (draft.contact ?? '').trim()
  if (contact) sections.push(`### 联系方式\n${contact}`)
  if (draft.includeDiagnostics && diagnostics.trim()) {
    sections.push(`### 脱敏诊断信息\n\`\`\`\n${diagnostics.trim()}\n\`\`\``)
  }
  const buildUrl = (body: string) => {
    const params = new URLSearchParams()
    params.set('title', title)
    params.set('body', body)
    params.set('labels', `feedback,${draft.category}`)
    return `${ISSUES_NEW_URL}?${params.toString()}`
  }
  let body = sections.join('\n\n')
  let url = buildUrl(body)
  while (url.length > MAX_ISSUE_URL_LENGTH && body.length > 0) {
    const overflow = url.length - MAX_ISSUE_URL_LENGTH
    body = body.slice(0, Math.max(0, body.length - Math.max(1, Math.ceil(overflow / 2))))
    url = buildUrl(body)
  }
  if (url.length > MAX_ISSUE_URL_LENGTH) url = buildUrl('')
  return url
}

export function formatFeedbackPlainText(draft: FeedbackDraft, diagnostics: string): string {
  const lines = [
    `反馈类型：${FEEDBACK_CATEGORY_LABELS[draft.category]}`,
    `标题：${draft.title.trim()}`,
    '',
    '问题描述：',
    draft.description.trim(),
  ]
  const contact = (draft.contact ?? '').trim()
  if (contact) lines.push('', `联系方式：${contact}`)
  if (draft.includeDiagnostics && diagnostics.trim()) {
    lines.push('', '脱敏诊断信息：', diagnostics.trim())
  }
  return lines.join('\n')
}
