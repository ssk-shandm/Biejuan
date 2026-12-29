import { invoke, isTauri } from '@tauri-apps/api/core'
import { SILICONFLOW_PRICE_PAGES } from '../config/siliconFlowPricing'
import { llmFetch } from '../composables/useLlmSettings'

export const SILICONFLOW_BASE_URL = 'https://api.siliconflow.cn/v1'
export const SILICONFLOW_API_KEYS_URL = 'https://cloud.siliconflow.cn/account/ak'

type PricePage = typeof SILICONFLOW_PRICE_PAGES[number]
type PriceStatus = 'free' | 'paid' | 'unknown'
let startupPrice: { page: PricePage; checkedAt: number; status: PriceStatus } | undefined

const unavailableUntil = new Map<string, number>()

function parsePrice(html: string, modelId: string): PriceStatus {
  // Parsing inside an unattached template keeps the remote markup inert.
  const template = document.createElement('template')
  template.innerHTML = html
  const body = template.content
  if (body.querySelector('meta[name="keywords"]')?.getAttribute('content') !== modelId) return 'unknown'
  const headings = [...body.querySelectorAll('h2')].filter(heading => heading.textContent?.trim() === '在线推理价格')
  if (headings.length !== 1) return 'unknown'
  const tables = headings[0]?.closest('section')?.querySelectorAll('table')
  if (tables?.length !== 1) return 'unknown'
  const table = tables[0]
  if (!table || table.tHead?.rows.length !== 1 || table.tBodies.length !== 1) return 'unknown'

  const prices = new Map<string, PriceStatus>()
  for (const row of table.tBodies[0]?.rows ?? []) {
    const label = row.cells[0]?.textContent?.trim().toLowerCase()
    if ((label !== '输入 tokens' && label !== '输出 tokens' && label !== '缓存 tokens') || prices.has(label) || row.cells.length !== 2) return 'unknown'
    const value = row.cells[1]?.textContent?.replace(/\s+/g, ' ').trim() ?? ''
    if (/^(?:免费|[¥￥]\s*0(?:\.0+)?)\s*\/\s*M Tokens$/i.test(value) || (label === '缓存 tokens' && value === '-')) {
      prices.set(label, 'free')
    } else if (/^[¥￥]\s*\d+(?:\.\d+)?\s*\/\s*M Tokens$/i.test(value)) {
      prices.set(label, 'paid')
    } else {
      return 'unknown'
    }
  }
  if (!prices.has('输入 tokens') || !prices.has('输出 tokens')) return 'unknown'
  return [...prices.values()].every(price => price === 'free') ? 'free' : 'paid'
}

async function readPrice(page: PricePage, signal?: AbortSignal): Promise<PriceStatus> {
  signal?.throwIfAborted()
  try {
    if (isTauri()) {
      const html = await invoke<string>('read_siliconflow_pricing', { route: page.route })
      signal?.throwIfAborted()
      return parsePrice(html, page.id)
    }
    const controller = new AbortController()
    const abort = () => controller.abort()
    const timeout = setTimeout(abort, 12000)
    signal?.addEventListener('abort', abort, { once: true })
    try {
      const response = await fetch(`/api/siliconflow-pricing/${page.route}`, {
        cache: 'no-store', credentials: 'omit', redirect: 'error', signal: controller.signal,
      })
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) return 'unknown'
      return parsePrice(await response.text(), page.id)
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abort)
    }
  } catch {
    signal?.throwIfAborted()
    return 'unknown'
  }
}

export async function prefetchNativeSiliconFlowPrice(model: string) {
  if (!isTauri()) return
  const page = SILICONFLOW_PRICE_PAGES.find(({ id }) => id === model)
  if (!page) return
  const status = await readPrice(page)
  if (status !== 'unknown') startupPrice = { page, status, checkedAt: Date.now() }
}

const unavailablePrice = '暂时无法确认硅基流动官网价格。请稍后重试；没有核实为免费的模型不会被调用。'

export function normalizeSiliconFlowApiKey(raw: string): string {
  const key = raw.trim().replace(/^Bearer\s+/i, '').trim()
  if (key.length < 8 || key.length > 512 || !/^[!-~]+$/.test(key)) {
    throw new Error('请粘贴在硅基流动中国站创建的完整 API Key。')
  }
  return key
}

async function getAvailablePricePages(apiKey: string, signal?: AbortSignal) {
  const key = normalizeSiliconFlowApiKey(apiKey)
  signal?.throwIfAborted()
  const controller = new AbortController()
  const abort = () => controller.abort()
  const timeout = setTimeout(abort, 15000)
  signal?.addEventListener('abort', abort, { once: true })
  let response: Response
  let payload: { data?: unknown }
  try {
    response = await llmFetch(`${SILICONFLOW_BASE_URL}/models?sub_type=chat`, {
      headers: { Authorization: `Bearer ${key}` },
      redirect: 'error',
      cache: 'no-store',
      signal: controller.signal,
    })
    if (response.ok) payload = await response.json()
    else payload = {}
  } catch {
    signal?.throwIfAborted()
    throw new Error('无法读取硅基流动的模型列表，请检查网络后重试。未向模型发送请求。')
  } finally {
    clearTimeout(timeout)
    signal?.removeEventListener('abort', abort)
  }
  if (response.status === 401) throw new Error('密钥无效，请到硅基流动中国站重新复制 API Key。')
  if (response.status === 403) throw new Error('账户无权访问，请在硅基流动完成实名认证后重试。')
  if (response.status === 429) throw new Error('查询太频繁，请稍后重试。')
  if (!response.ok || !Array.isArray(payload?.data)) throw new Error('暂时无法确认可用模型，未向模型发送请求。')
  const ids = new Set(payload.data.map((item: { id?: unknown } | null) => item?.id))
  return SILICONFLOW_PRICE_PAGES.filter(({ id }) => ids.has(id) && (unavailableUntil.get(id) ?? 0) <= Date.now())
}

export async function getSiliconFlowCandidates(apiKey: string, signal?: AbortSignal) {
  const available = await getAvailablePricePages(apiKey, signal)
  const statuses = await Promise.all(available.map(page =>
    startupPrice?.page === page && Date.now() - startupPrice.checkedAt < 60000
      ? startupPrice.status
      : readPrice(page, signal),
  ))
  signal?.throwIfAborted()
  const free = available.filter((_, index) => statuses[index] === 'free')
  if (!free.length && statuses.includes('unknown')) throw new Error(unavailablePrice)
  return free
}

export async function verifySiliconFlowModel(apiKey: string, model: string, signal?: AbortSignal) {
  const available = await getAvailablePricePages(apiKey, signal)
  const page = available.find(({ id }) => id === model)
  if (!page) throw new Error('所选模型当前不可用。未发送文档，请回模型设置刷新并重新选择。')
  const status = await readPrice(page, signal)
  if (status === 'unknown') throw new Error(unavailablePrice)
  if (status === 'paid') throw new Error('官网价格显示所选模型并非免费。未发送文档，请回模型设置重新选择。')
}

export function siliconFlowRejection(status: number, modelId: string) {
  if (status === 404 || status === 429) unavailableUntil.set(modelId, Date.now() + (status === 404 ? 300000 : 60000))
  if (status === 401) return '硅基流动密钥无效，请重新连接。'
  if (status === 402) return '硅基流动返回计费或额度异常，已停止转换。请到官网核对价格和用量。'
  if (status === 403) return '硅基流动拒绝访问，请核对实名认证和模型权限。'
  if (status === 404) return '所选硅基流动模型不可用，请回设置刷新候选。'
  if (status === 429) return '硅基流动模型已限流或用量不足，请稍后重试或手动选择其他候选。'
  return ''
}
