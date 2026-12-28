## 更新摘要

- 修复桌面端连接本地网关时提示 `Failed to fetch` 或 `url not allowed on the configured scope` 的问题：模型列表、连接测试和文档转换改用 Tauri 原生 HTTP，不再经过 WebView 的 CORS 预检。
- 修复 AI 转换的复合题包含简答题、程序分析题或编程题子题时，保存到本机题库失败的问题。
- 改善设置页与移动端的切换过渡和滚动位置，并修复 Mermaid 图表文字标签不显示的问题。

## 详细更新

本次为 v0.2.8 补丁版本，日期：2026-12-28。构建与发布状态见本版本 GitHub Release。

### 本地网关接入

- 桌面端的模型列表、连接测试和文档转换改为通过 Tauri 原生 HTTP（`@tauri-apps/plugin-http` 2.5.4）发起请求，Web 和 Android 继续使用浏览器 `fetch`。
- 注册 `tauri-plugin-http`，新增 `http:default` 权限并允许带端口的 `http://*:*` 与 `https://*:*` 地址；保留原有的重定向、超时和取消语义。
- 桌面端连接本机 Magpie 网关时可填写 `http://127.0.0.1:3425/v1`。纯网页版仍受浏览器 CORS 限制，需要网关自身允许跨域访问。

### 复合题子题校验

- 子题类型校验与 JSON Schema 和转换器对齐：`short-answer`、`program-analysis`、`code` 子题可以通过保存前校验，并统一按文本题加载。
- 判断题、综合题及未知子题类型仍被拒绝；错误信息会显示实际 type 值。仓库自带示例题库不再被误拒。

### 界面细节

- 优化设置页及移动端切换 AI 模型配置、文档转换和运行终端的过渡与滚动位置。
- 修复 Mermaid 图表节点文字标签不显示的问题。

### 验证

- `npm run verify`：配置检查、lint、类型检查及 179 项前端/数据测试通过；`cargo test` 20 项通过。
- `npm run build`、`npm run tauri:build` 和 `npm run release:check` 通过；Windows x64 NSIS 安装包构建成功。
- macOS 通用包由 [macOS Build 工作流](https://github.com/ssk-shandm/Biejuan/actions/runs/52259788842) 构建，`.app` / `.dmg` 自动验收和静态复验通过，包含 Apple Silicon 与 Intel 架构。
- 用户提供的运行日志确认本地 Magpie 网关请求成功，223 道题通过 JSON Schema 校验。未在最终安装包上执行人工安装或覆盖升级验收。

## 安装与注意事项

- Windows x64 安装包：`biejuan-0.2.8-x64-setup.exe`，需要 WebView2；安装器未做 Authenticode 签名，系统可能提示未知发布者。
- macOS 通用安装包：`biejuan-0.2.8-macos-universal.dmg`，包含 Apple Silicon 和 Intel 架构，最低系统版本 macOS 11.0；未经过 Apple 公证，首次打开可能遇到 Gatekeeper 提示。
- 本次发布 Windows x64 与 macOS 通用包，不发布 Android 版本。
- 安装前请在「题库资源」导出全量备份；沿用应用标识和用户数据目录，覆盖升级沿用既有数据。
- 桌面端连接本机 Magpie 网关可填写 `http://127.0.0.1:3425/v1`；网页版仍需网关自身允许跨域访问。
- 发布时在 Release 正文列出安装包的字节数和 SHA-256，不另附校验文件。
