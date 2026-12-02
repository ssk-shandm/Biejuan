export const SILICONFLOW_PRICE_PAGES = [
  { id: 'XingChenAGI/Xing4.0-29B', label: '星辰 Xing4.0-29B', route: 'xing4' },
  { id: 'THUDM/GLM-Z1-9B-0414', label: '智谱 GLM-Z1-9B', route: 'glm-z1' },
] as const

export function siliconFlowModelPage(modelId: string) {
  return `https://www.siliconflow.cn/models/${encodeURIComponent(modelId)}`
}
