## 更新摘要

- 在「设置 → 新手教程」新增快速问题反馈入口，无需 GitHub 账号即可直接提交 Bug、AI 转换问题或功能建议，并可选附带脱敏后的运行日志。
- 内置客户端与服务端多层防刷限流保护，同时保留前往 GitHub 预填模板提交和一键复制反馈内容的兜底方式。
- 本版本起 Windows 与 macOS 安装包统一采用英文 Biejuan 文件名分发，方便跨平台下载与校验。

## 详细更新

本次为 v0.2.10 版本，日期：2026-12-29。构建与发布状态见本版本 GitHub Release。

### 免账号快速反馈

- 在「设置 → 新手教程」下方新增 `QuickFeedbackCard.vue`，支持选择反馈类型（Bug 反馈 / AI 转换问题 / 功能建议）、填写标题与描述、可选填联系方式，并默认不勾选「附带脱敏后的版本信息与最近 30 条运行日志」。
- 新增 `src/services/feedbackService.ts`，实现表单校验、外链数量限制、客户端本地冷却限流（10 分钟间隔、24 小时 3 次）、诊断日志二次密钥脱敏、Web Crypto SHA-256 无感 PoW 求解，并通过统一的 `llmFetch` 通道提交，兼顾桌面端与 Web 端。
- `src/config/appInfo.ts` 默认接入在线反馈中继 `https://ssk-shandm.pages.dev/api/biejuan-feedback`（环境变量 `VITE_FEEDBACK_ENDPOINT` 可覆盖或置空降级）；同步在 `useNewcomerTour.ts` 末尾步骤补充反馈入口提示。
- 新增 `services/feedback-relay/` 无依赖中继源码（支持 Cloudflare Worker / Pages Function，含 HMAC Challenge 签名、PoW 防重放、单 IP 与全站小时/日熔断、内容去重与 HTML 转义）及部署说明。
- 新增自动化回归测试 `scripts/test-feedback.mjs`，并更新 `scripts/test-newcomer-tour.mjs` 与 `scripts/test-v02-data-safety.mjs`。

### 英文安装包命名

- Windows 与 macOS 正式发布安装包文件名统一为 `Biejuan-0.2.10-x64-setup.exe` 与 `Biejuan-0.2.10-macos-universal.dmg`（不附加中文标签），同时保持应用自动更新匹配与个人主页 Release 解析完全兼容。

### 验证

- `npm run check:macos`：16 项静态预检通过。
- `npm run verify`：配置检查（13 个 JSON 文件、4 个 Prompt）、lint、类型检查及 214 项前端/数据测试（含 `scripts/test-feedback.mjs`）通过；`cargo test` 20 项通过。
- `npm run build`、`npm run tauri:build -- --bundles nsis` 和 `npm run release:check` 通过；Windows x64 NSIS 安装包构建成功（导出为 `Biejuan-0.2.10-x64-setup.exe`）。
- 线上中继 `https://ssk-shandm.pages.dev/api/biejuan-feedback?action=challenge` 已实测正常返回带签名的 PoW Challenge。
- macOS 通用包由 [macOS Build 工作流](https://github.com/ssk-shandm/Biejuan/actions/runs/52509457873) 构建，`.app` / `.dmg` 自动验收（24 项 0 失败，含 Apple Silicon 与 Intel 架构、8 秒启动冒烟）与 Windows 侧 `npm run inspect:macos` 静态复验通过（导出为 `Biejuan-0.2.10-macos-universal.dmg`）。
- 尚未在最终安装包上执行人工安装与覆盖升级验收。

## 安装与注意事项

- Windows x64 安装包：`Biejuan-0.2.10-x64-setup.exe`，需要 WebView2；安装器未做 Authenticode 签名，系统可能提示未知发布者。
- macOS 通用安装包：`Biejuan-0.2.10-macos-universal.dmg`，包含 Apple Silicon 和 Intel 架构，最低系统版本 macOS 11.0；未经过 Apple 公证，首次打开可能遇到 Gatekeeper 提示。
- 本次发布 Windows x64 与 macOS 通用包，不发布 Android 版本。
- 安装前请在「题库资源」导出全量备份；沿用应用标识和用户数据目录，覆盖升级沿用既有数据。
- 发布时在 Release 正文列出安装包的字节数和 SHA-256，不另附校验文件。
