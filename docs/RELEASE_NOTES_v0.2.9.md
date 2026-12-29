## 更新摘要

- 升级 AI 文档转换能力：自动注入跨段/跨页公共材料原文，优化代码块与复合题切块边界、多空填空格式、题干括号内嵌答案脱敏以及长答案区分片匹配，提升复杂题库识别稳定度。
- 修复离开运行终端或设置页时中止 AI 文档转换的问题：转换任务改为后台持续运行，并可在运行终端顶部栏查看状态与主动取消。
- 修复做题/专项模式下「导出错题」按钮仅在标记「蒙对」后才显示及漏导当前会话错题的问题；重置进度后不再误导出历史错题本。
- 修复硅基流动快捷接入拒绝新格式 API Key 的问题，不再硬编码 `sk-` 前缀并统一走桌面端原生 HTTP 通道。
- 完成前后端模块化架构整理，提升代码内聚度与后续维护效率。

## 详细更新

本次为 v0.2.9 版本，日期：2026-12-29。构建与发布状态见本版本 GitHub Release。

### AI 文档转换升级

- 流水线支持解析结构分析阶段标注的 `materialsLineRange` 及前邻材料区段，将公共材料正文自动注入 `convert` 上下文，避免跨页阅读、完形及案例大题丢失材料。
- 结构分析行轮廓上限提升至 160 字符、分段续行上限提升至 4500 字符；改进 `buildChunks` 切块策略，禁止在 Markdown 代码围栏内部切分，避免把复合题小问拆散。
- 升级内置 4 套转换 Prompt 与手动导出 Prompt：强化题干括号/横线内嵌答案脱敏（防剧透）、统一多空填空 `______` 与中文分号 `；` 分隔、补充复杂题型 Few-Shot 示例及高频 Schema 失败修复规则。
- 答案匹配发送更完整的题干预览和选择题选项摘要，并对超长多区段答案区执行分片匹配，降低长文档漏配与超上下文风险。

### 后台转换保活

- 将文档转换任务状态与 `AbortController` 提升为模块级单例 composable（`src/composables/useDocumentConversion.ts`），卸载 `AiDocumentConverter.vue` 不再中止正在运行的转换任务。
- 在运行终端顶部栏显示转换进行中状态与「取消转换」按钮，支持随时主动中止；同步更新新手教程终端步骤文案。

### 做题/专项模式导出错题修复

- 新增 `exportableWrongCount`，在做题、专项和考试模式下实时统计当前会话答错题（含复合题答错子题）、蒙对题及当前显式活跃错题本的去重并集。
- 修复 `exportWrongQuestions()` 仅导出错题本内已存记录的问题；执行「重置/清空」后不再误显示或误导出历史旧错题本。

### 硅基流动密钥规则兼容

- 移除对硅基流动 API Key 的 `sk-` 前缀与有限字符集硬编码校验，改为 `normalizeSiliconFlowApiKey` 归一化（去空白、自动剥离误复制的 `Bearer ` 前缀、校验长度 8–512 与可见 ASCII 字符防 Header 注入），由服务端权威判定密钥有效性。
- 硅基流动模型列表查询改用统一的 `llmFetch` 通道，保存时写入清洗后的干净密钥。

### 架构整理与仓库卫生

- 前端：拆分 `useQuiz.ts`、`quizStore.ts`、`AiDocumentConverter.vue`、`questionBankConverter.ts`、`SettingsPage.vue`、`AiModelSettings.vue`、`QuestionDisplay.vue` 为高内聚子模块与 composable，统一 `isTauriRuntime()` 与持久化键常量，消除双端导入弹窗与派生计算重复；清理 `vite.config.ts` 中已废弃的 `wrongNotebooksApi()`、`App.vue` 死样式及根目录临时脚本 `start-test.bat`。
- 后端：将 `src-tauri/src/lib.rs` 按域拆分为 `siliconflow.rs`、`llm_config.rs`、`bank_commands.rs`、`updater.rs`，保持全部 18 个 Tauri Command 与安全校验契约不变。
- 同步更新相关自动化测试与 `docs/ARCHITECTURE.md`。

### 验证

- `npm run check:macos`：16 项静态预检通过。
- `npm run verify`：配置检查（13 个 JSON 文件、4 个 Prompt）、lint、类型检查及 198 项前端/数据测试通过；`cargo test` 20 项通过。
- `npm run build`、`npm run tauri:build -- --bundles nsis` 和 `npm run release:check` 通过；Windows x64 NSIS 安装包构建成功。
- macOS 通用包由 [macOS Build 工作流](https://github.com/ssk-shandm/Biejuan/actions/runs/52495883181) 构建，`.app` / `.dmg` 自动验收（24 项 0 失败，含 Apple Silicon 与 Intel 架构、8 秒启动冒烟）与 Windows 侧 `npm run inspect:macos` 静态复验通过。
- 尚未在最终安装包上执行人工安装与覆盖升级验收。

## 安装与注意事项

- Windows x64 安装包：`biejuan-0.2.9-x64-setup.exe`，需要 WebView2；安装器未做 Authenticode 签名，系统可能提示未知发布者。
- macOS 通用安装包：`biejuan-0.2.9-macos-universal.dmg`，包含 Apple Silicon 和 Intel 架构，最低系统版本 macOS 11.0；未经过 Apple 公证，首次打开可能遇到 Gatekeeper 提示。
- 本次发布 Windows x64 与 macOS 通用包，不发布 Android 版本。
- 安装前请在「题库资源」导出全量备份；沿用应用标识和用户数据目录，覆盖升级沿用既有数据。
- 发布时在 Release 正文列出安装包的字节数和 SHA-256，不另附校验文件。
