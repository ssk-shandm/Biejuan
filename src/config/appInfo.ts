export const APP_NAME = '别卷'
export const APP_VERSION_FALLBACK = '0.2.10'
export const GITHUB_OWNER = 'ssk-shandm'
export const GITHUB_REPO = 'Biejuan'
export const REPOSITORY_URL = `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}`
export const RELEASES_URL = `${REPOSITORY_URL}/releases/latest`
export const ISSUES_NEW_URL = `${REPOSITORY_URL}/issues/new`
export const DEFAULT_FEEDBACK_ENDPOINT = 'https://ssk-shandm.pages.dev/api/biejuan-feedback'
/** 在线反馈中继地址；显式设为空字符串时界面降级为 GitHub 预填或复制反馈内容。 */
export const FEEDBACK_ENDPOINT: string = (import.meta.env?.VITE_FEEDBACK_ENDPOINT ?? DEFAULT_FEEDBACK_ENDPOINT).trim()
export const FEEDBACK_CLIENT_LIMITS = {
  minIntervalMs: 10 * 60 * 1000,
  maxPerDay: 3,
  minTitleLength: 4,
  maxTitleLength: 80,
  minBodyLength: 10,
  maxBodyLength: 2000,
}
export const LICENSE_NAME = 'MIT License'
export const LICENSE_URL = `${REPOSITORY_URL}/blob/main/LICENSE`
export const COPYRIGHT_LINE = 'Copyright © 2026 ssk-shandm'

/**
 * 更新包下载加速前缀，按顺序尝试，最后始终回退 GitHub 官方地址。
 *
 * 中国大陆直连 GitHub Releases 经常超时，普通用户也不会为此配置代理，
 * 所以默认先走公共镜像。这些镜像都是第三方公益服务，单个可能临时不可用，
 * 因此配置多个按顺序重试；留空数组即完全直连官方地址。
 *
 * 顺序按 2026-10-22 实测调整：ghfast.top 当时超时，gh-proxy.com 正常返回，
 * 故把可用的放在前面，减少用户等待首个镜像超时的时间。
 *
 * 注意：新增镜像域名时，必须同步更新 src-tauri/src/lib.rs 的
 * validate_update_url 白名单，否则下载请求会被 Rust 端拒绝。
 */
export const UPDATE_DOWNLOAD_ACCELERATORS = [
  'https://gh-proxy.com',
  'https://ghfast.top',
] as const
