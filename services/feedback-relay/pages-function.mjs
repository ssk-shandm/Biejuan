import { handleFeedbackRequest } from '../lib/core.mjs'

/**
 * Cloudflare Pages Function 适配器。
 * 复制到站点仓库 functions/api/biejuan-feedback.js，并把 core.mjs 放在 functions/lib/core.mjs。
 */
export function onRequest(context) {
  return handleFeedbackRequest(context.request, context.env)
}
