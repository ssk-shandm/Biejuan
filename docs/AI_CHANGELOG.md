# AI 更新记录

记录每次由 AI 协助完成的改动，便于回溯与回滚。最新在最上面。

格式约定：

- 每条记录包含：日期、阶段（前期准备 / Bug 优化 / 项目迭代 / 添加功能 / 删除功能）、目的、涉及文件、核心变更、验证结果。
- 只记录已经落地的改动；尚未确认的想法写入 [TODO](../docs/ROADMAP_0.2_TO_1.0.md)。
- 提交与推送需单独确认，不在本文件内自动执行。

---

## 2026-12-29 · 项目迭代 · 准备并发布 v0.2.10

**改动**：
- 版本号同步为 v0.2.10（`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src/config/appInfo.ts`）；新增 `docs/RELEASE_NOTES_v0.2.10.md`，更新 `README.md` 与 `docs/TAURI_GUIDE.md` 版本入口与英文安装包命名规范（`Biejuan-<版本>-x64-setup.exe` / `Biejuan-<版本>-macos-universal.dmg`）。
- 汇总新增功能：新手教程页快速问题反馈卡片（`QuickFeedbackCard.vue`、`feedbackService.ts`、默认接入 `https://ssk-shandm.pages.dev/api/biejuan-feedback`、多层防刷限流与日志脱敏、GitHub 预填与复制兜底）、`services/feedback-relay/` 中继源码及 `scripts/test-feedback.mjs` 回归测试。

**验证**：`npm run check:macos` 16 项通过；`npm run verify` 通过（配置检查、lint、类型检查及 214 项前端/数据测试）；`cargo test` 20 项通过；`npm run build`、`npm run tauri:build -- --bundles nsis`、`npm run release:check` 通过并产出 `Biejuan-0.2.10-x64-setup.exe`。线上中继 `https://ssk-shandm.pages.dev/api/biejuan-feedback?action=challenge` 实测正常返回签名 Challenge。已推送 main（`a75e5c6`）、`v0.2.10` 标签与 GitHub Release；macOS Build 工作流（run 52509457873）通过 `.app` / `.dmg` 自动验收（24 项 0 失败）与 Windows 侧 `npm run inspect:macos` 静态复验，并以英文文件名 `Biejuan-0.2.10-macos-universal.dmg` 发布。

## 2026-12-29 · 项目迭代 · 准备并发布 v0.2.9

**改动**：
- 版本号同步为 v0.2.9（`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src/config/appInfo.ts`）；新增 `docs/RELEASE_NOTES_v0.2.9.md`，更新 `README.md` 与 `docs/TAURI_GUIDE.md` 版本入口。
- 汇总本轮已完成改动：前后端模块化重构（`useQuiz.ts`、`quizStore.ts`、`AiDocumentConverter.vue`、`questionBankConverter.ts`、`SettingsPage.vue`、`AiModelSettings.vue`、`QuestionDisplay.vue` 与 `src-tauri/src/lib.rs` 拆分，统一 `runtimeEnv.ts` / `storageKeys.ts`，清理 `wrongNotebooksApi()`、`App.vue` 死样式及 `start-test.bat`）；AI 文档转换流水线与 4+1 套 Prompt 升级；转换任务后台保活与终端取消入口；做题/专项模式「导出错题」显示条件与导出范围修复；硅基流动 API Key 规则兼容与 `llmFetch` 统一。

**验证**：`npm run check:macos` 16 项通过；`npm run verify` 通过（配置检查、lint、类型检查及 198 项前端/数据测试）；`cargo test` 20 项通过；`npm run build`、`npm run tauri:build -- --bundles nsis`、`npm run release:check` 通过并生成 Windows x64 NSIS 安装包。已推送 main（`2aa66d9`）、`v0.2.9` 标签与 GitHub Release；macOS Build 工作流（run 52495883181）通过 `.app` / `.dmg` 自动验收（24 项 0 失败）与 Windows 侧 `npm run inspect:macos` 静态复验。

## 2026-12-28 · 项目迭代 · 准备并发布 v0.2.8

**改动**：版本号同步为 v0.2.8（`package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src/config/appInfo.ts`）；新增 `docs/RELEASE_NOTES_v0.2.8.md`，`README.md`、`docs/TAURI_GUIDE.md` 的版本入口指向 v0.2.8。本版汇总桌面端本地网关原生 HTTP 接入与端口作用域修复、复合题子题类型校验修复，以及工作区已有的界面切换动效和 Mermaid 文字修复。

**验证**：`npm run verify` 通过（179 项测试，含 lint、type-check、config:check）；`cargo test` 20 项通过；`npm run build`、`npm run tauri:build`、`npm run release:check` 通过并生成 Windows x64 NSIS 安装包。已推送 main、v0.2.8 标签与 GitHub Release；macOS Build 工作流（run 52259788842）通过 `.app` / `.dmg` 自动验收和静态复验，并补传 `biejuan-0.2.8-macos-universal.dmg`。

## 2026-12-28 · Bug 优化 · 放行复合题的简答、程序分析与编程子题

**目的**：用户提供的运行时日志显示，原生 HTTP 已正常调用 Magpie（15:37–15:41 多次模型响应成功，223 道题通过 JSON Schema 校验），但保存题库时在 `inspectBank` 被拦下：子题类型白名单只有文本题、单选、多选、填空，误拒了 Schema 和转换器均允许的 `short-answer`、`program-analysis`、`code` 子题。仓库自带的 `question-bank.example.json` 也会被同样误拒。

**改动**：`src/utils/bankImport.ts` 的子题类型校验按 `normalizeQuestionType` 的结果放行简答题、程序分析题和编程题（加载时仍由 `normalizeSubQuestion` 统一归一为文本题），继续拒绝判断、综合和未知子题类型；错误信息带上实际 type 值。`scripts/test-v02-data-safety.mjs` 新增回归：示例题库及含三类新增子题的 AI 复合题通过 `inspectBank`，非法子题类型仍被拒绝。

**验证**：`node --test scripts/test-v02-data-safety.mjs` 19 项通过；`npm run verify` 179 项测试通过（含 lint、type-check、config:check）。`npm run tauri:build` 重新构建通过。

## 2026-12-28 · Bug 优化 · 修复桌面端原生 HTTP 的端口作用域

**目的**：安装上一版修复后，桌面端提示 `url not allowed on the configured scope: http://127.0.0.1:3425/v1/models`。原因是 URLPattern 的 `http://*` 只匹配默认端口，3425 端口被 Tauri HTTP 作用域拒绝。

**改动**：`src-tauri/capabilities/default.json` 的 `http:default` 允许项改为 `http://*:*` 与 `https://*:*`。`scripts/test-llm-endpoints.mjs` 增加端口通配的回归断言。

**验证**：用 `urlpattern` 0.3.0 实测 `http://*` 对 `http://127.0.0.1:3425/v1/models` 返回 false、`http://*:*` 返回 true；`npm run verify` 178 项测试通过；`npm run tauri:build` 通过，新安装包构建产物的 `capabilities.json` 已包含 `http://*:*`。

## 2026-12-27 · Bug 优化 · 桌面端原生 HTTP 接入本地 Magpie 网关

**目的**：本机 Magpie 网关可连通，但桌面端 WebView 的 `fetch` 会被 CORS 预检拦住：Magpie 日志只收到 `OPTIONS` 并以 `no API key was sent` 拒绝；走 LAN IP 时，该入口还要求已启用的 gateway key。改为桌面端走 Tauri 原生 HTTP，Web 端保持浏览器 `fetch`。

**改动**：`src/composables/useLlmSettings.ts` 新增 `llmFetch`：Tauri 运行时延迟加载 `@tauri-apps/plugin-http`，其余运行方式保持浏览器 `fetch`；保留 `redirect: 'error'` 不跟随重定向的语义，并在超时/取消时抛出原始 `AbortSignal.reason`。`fetchAvailableModels`、`src/components/AiModelSettings.vue` 的连接测试、`src/services/llmClient.ts` 的流式对话都改用它；超时判断改为检查 `controller.signal.aborted`。`src-tauri/src/lib.rs` 注册 `tauri_plugin_http::init()`，`src-tauri/capabilities/default.json` 新增 `http:default` 与 `http://*`、`https://*` 作用域（允许用户自填 API 地址）。`package.json`、`package-lock.json` 固定 `@tauri-apps/plugin-http` 2.5.4，`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock` 固定 `tauri-plugin-http` 2.5.4，Tauri 仍为 2.11.2。`scripts/test-llm-endpoints.mjs` 新增 3 项回归测试；`README.md` 补充桌面原生通道与 Web 端差异。

**验证**：`npm run verify` 通过（177 项测试，含 lint、type-check、config:check）；`cargo test` 20 项通过；`cargo check`、`npm run build`、`npm run tauri:build`、`npm run release:check` 通过，并生成 v0.2.7 Windows 安装包。排查时 Magpie 日志里的失败请求只有 `OPTIONS`；直接以应用配置的 key 向 `127.0.0.1:3425/v1/chat/completions` 发 POST 返回 200 与 `OK`，切换后的本地配置请求 `/v1/models` 也返回 200 且包含 `group/deepseek`。尚未在安装后的窗口里手动点击测试连接做验收。

## 2026-12-03 · 项目迭代 · 将 v0.2.7 同步到主开发目录

**改动**：`main` 快进至正式标签 `v0.2.7`（`b0f3553`）。保留本地界面改动、题库、错题本和模型配置；发布工作树及其安装包未变动。

**验证**：`npm run verify`（174 项测试）及 `npm run release:check` 通过。浏览器确认首页仍列出本地题库、「关于与更新」显示 `v0.2.7`，AI 设置包含硅基流动快捷接入和自定义 API 两个入口。

## 2026-12-02 · 添加功能 · 准备 v0.2.7 硅基流动快捷接入

**改动**：`src/components/AiModelSettings.vue`、`src/components/AiDocumentConverter.vue`、`src/composables/useLlmSettings.ts`、`src/services/llmClient.ts` 区分快捷连接和自定义连接。`src/config/siliconFlowPricing.ts`、`src/services/siliconFlow.ts`、`src/App.vue` 和 `src-tauri/src/lib.rs` 支持安装版直接核价，`vite.config.ts` 和 `docker/nginx.conf` 为 Web 提供同源核价，不转发密钥。无法确认免费时停止转换，不发送文档、不切换模型。

**发行范围**：同步教程、公开配置说明、Node/Rust/Tauri/前端版本和 `docs/RELEASE_NOTES_v0.2.7.md`。以 v0.2.6 为基线，不纳入未提交的界面动效、排版和宣传资料改动。

**验证**：174 项前端测试、20 项 Rust 测试、生产构建、发行资源检查及 16 项 macOS 打包预检通过。在独立候选的浏览器预览中，以模拟账号列表配合官网真实价格验证候选筛选；模拟收费或核价失败时，两次都未发起模型调用。

## 2026-12-02 · 项目迭代 · 准备 v0.2.6 双平台发行

**目的**：从同一版本源码构建 Windows x64 NSIS 安装程序和 macOS 通用测试包，不覆盖 v0.2.5 资产。

**改动**：同步 `package.json`、`package-lock.json`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/tauri.conf.json`、`src/config/appInfo.ts` 的版本。`.github/workflows/macos-build.yml` 将验收通过的资产上传到发行草稿，等双端资产齐备后发布；更新 `docs/MACOS_BUILD.md`、`docs/TAURI_GUIDE.md` 和 `docs/RELEASE_NOTES_v0.2.6.md`。构建验收结果随 GitHub Release 留档。

## 2026-12-02 · Bug 优化 · 修复 macOS DMG 静态复验误报

**目的**：首次 CI 已成功构建、挂载和验签，但静态复验误报 DMG 损坏，导致安装包未上传。

**改动**：`scripts/inspect-macos-artifact.mjs` 分开校验数据叉和主 CRC32，解析 `blkx` 数组中的所有 `mish` 块，并识别分区偏移、零填充块。保留 `.sha256`、CRC32 不一致和结构损坏的拦截。更新 `scripts/test-inspect-macos-artifact.mjs` 测试样本和 `docs/MACOS_BUILD.md`。

**验证**：29 项 macOS 相关测试通过；在真实 `hdiutil` 生成的 HFS+ UDZO、多分区镜像和模拟仅含主 CRC32 的样本上运行 CLI，合法样本未误报，改坏的样本仍被拦截。别卷安装包待推送后重新跑 CI。

## 2026-12-01 · 项目迭代 · macOS 打包迁移与窗口截图验收

**目的**：迁移已停用的构建机，让没有 Mac 的用户也可以查看实际应用窗口。

**改动**：`.github/workflows/macos-build.yml` 改用 `macos-15`，仅手动验收时尝试截图；`scripts/macos-acceptance.sh` 调用新增的 `scripts/capture-macos-gui.swift`，定位实际 `.app` 的首页和文档转换，只截该进程的窗口。报告分别记两页结果，缺少权限时不把进程存活当作 GUI 通过。`.gitignore` 与 `docs/MACOS_BUILD.md` 同步更新；`scripts/test-llm-settings.mjs` 改用已入库的无密钥示例，避免干净检出依赖本地配置。

**验证**：在以当前提交为底、仅覆盖拟提交文件的干净副本上，16 项预检与 `npm run verify` 的 172 项测试通过。工作流 YAML 和 Shell 语法通过；Windows 模拟验证两张成功、只截首页、权限不可用和禁用截图的报告分支。实际 `.app`、`.dmg` 和截图待 GitHub Actions 首次运行。

## 2026-12-01 · 添加功能 · 硅基流动快捷接入自动核价

**目的**：区分账号可用和官网免费，转换前无需手动确认价格。

**改动**：`docker/nginx.conf`、`vite.config.ts` 提供固定的同源核价路由，不转发密钥；`src-tauri/src/lib.rs`、`src/App.vue` 支持安装版直接读官网并在启动时预取已配置模型。`src/config/siliconFlowPricing.ts`、`src/services/siliconFlow.ts` 按完整模型 ID 核对输入和输出价格；`src/components/AiModelSettings.vue` 自动预选已核实的候选，`src/components/AiDocumentConverter.vue` 在发送文档前重新核价，失败或收费时拦截，不换模型。新手教程、README 和公开配置说明同步更新。

**验证**：本地浏览器通过 Vite 同源路由读取两个候选的真实官网价格；用独立 Nginx 进程验证同一配置可返回两个正式模型的价格，未知路由返回 404。模拟模型输出收费及核价接口失败，均未发起模型调用。前端验证 171 项、Rust 测试 20 项及生产构建通过。

## 2026-12-01 · 项目迭代 · 说明硅基流动快捷接入免费模型

**目的**：让用户知道快捷接入会自动从内置免费模型清单中匹配并预选账户可用的模型，无需手填接口地址和模型 ID。

**变更**：更新 `src/components/AiModelSettings.vue`、`src/composables/useNewcomerTour.ts` 和 `README.md`。仍需用户确认并保存，转换前仍需核对官网价格，接入逻辑不变。

**验证**：在本地浏览器打开「设置 → AI 模型配置」，确认快捷接入卡片显示新文案。

## 2026-12-01 · 添加功能 · Windows 侧 macOS 产物静态检查器

**目的**：CI 验收跑在构建机上，验证不了「用户实际下载到的那个文件」。补一个不需要 Mac 的检查器，能发现下载截断、校验和不符、架构不对、身份信息错误、私人题库误打包。

**新增文件**

| 文件 | 作用 |
| --- | --- |
| `scripts/inspect-macos-artifact.mjs` | 纯 Node 实现 UDIF / ZIP / plist / Mach-O / icns 解析，静态检查 dmg 与 .app.zip |
| `scripts/test-inspect-macos-artifact.mjs` | 18 项测试：用构造出的最小合法产物验证「好包能过、坏包能拦」 |

**修改文件**

| 文件 | 变更 |
| --- | --- |
| `package.json` | 新增 `inspect:macos` 脚本 |
| `.github/workflows/macos-build.yml` | 打包验收后追加一步 `npm run inspect:macos`，保证检查器面对真实产物也能通过 |
| `scripts/check-macos-readiness.mjs` | 预检项从 15 增至 16，新增检查器存在性校验 |
| `scripts/test-macos-config.mjs` | 工作流步骤顺序断言加入 `inspect:macos` |
| `docs/MACOS_BUILD.md` | 验收章节改为三层：CI 真机验收 / Windows 静态复核 / 手动真机验收 |

**设计取舍**

- 解析成功但值不对 = FAIL；格式超出解析能力（如 lzfse 压缩的 chunk）= WARN。不因为解析器不认识某种压缩算法就否掉一个本来正常的产物。
- 校验和同时比对「数据叉校验和」与「主校验和」，任一匹配即通过，避免 UDIF 版本差异导致误判。

**验证**

- `node --test scripts/test-inspect-macos-artifact.mjs` → 18 项通过
- `node --test scripts/test-macos-config.mjs` → 8 项通过
- `npm run check:macos` → 16 项全部 PASS

---

## 2026-12-01 · 项目迭代 · 增加 macOS 构建与验收能力

**目的**：在只有 Windows 机器的前提下，具备产出并验收 macOS `.app` / `.dmg` 的能力。

**新增文件**

| 文件 | 作用 |
| --- | --- |
| `.github/workflows/macos-build.yml` | 在 `macos-14` runner 上构建 universal 包；手动触发或打 `v*` 标签触发；归档 dmg、sha256、验收报告；标签触发时自动挂 Release |
| `src-tauri/tauri.macos.conf.json` | macOS 平台覆盖配置：只产 `.app`、关闭 hardened runtime、最低系统 11.0、`Education` 分类 |
| `scripts/check-macos-readiness.mjs` | 静态预检（15 项）：配置分离、合并后 schema 校验、icns 块结构、PNG 尺寸、Rust cfg 隔离、CI 工作流完整性 |
| `scripts/build-macos.mjs` | 只在 macOS 上执行的 `.app` 构建入口，非 darwin 直接拒绝 |
| `scripts/make-macos-dmg.sh` | 先 `codesign` 再 `hdiutil create`，产出 dmg + sha256 |
| `scripts/macos-acceptance.sh` | 产物验收：签名、架构、Gatekeeper、镜像挂载、启动冒烟，生成 markdown 报告 |
| `scripts/test-macos-config.mjs` | 7 项回归测试，锁住上述配置不被误改 |
| `docs/MACOS_BUILD.md` | 构建、验收、用户放行、后续正式签名的完整说明 |

**修改文件**

| 文件 | 变更 |
| --- | --- |
| `package.json` | 新增 `check:macos`、`tauri:build:mac`、`bundle:dmg:mac`、`verify:macos` 四个脚本；未改动任何既有脚本 |
| `src/composables/useVersion.ts` | 新增 `isMacDesktop()` 与 `canAutoInstall`；macOS 匹配 `.dmg` 资产，`downloadAndInstall` 在 macOS 上直接抛错，不再尝试执行 NSIS |
| `src/components/UpdateDialog.vue` | 按 `canAutoInstall` 分支：macOS 隐藏「下载并安装」，改为引导前往 Release 下载 dmg |
| `.gitignore` | 追加 macOS 产物与验收报告（`*.app/`、`*.dmg.sha256`、`macos-acceptance-report.md`、`.DS_Store`） |
| `docs/README.md` | 文档索引补充 macOS 指南与 AI 更新记录入口 |

**未改动**

- `src-tauri/tauri.conf.json` 的 `bundle.targets` 仍是 `nsis`，Windows 打包路径完全不变。
- Rust 源码零改动：`windows_sys` 与 `std::os::windows` 原本就已在 `#[cfg(windows)]` 内，`lib.rs` 也已有 `target_os = "macos"` 的 `open` 分支。

**验证**

- `npm run check:macos` → 15 项全部 PASS
- `node --test scripts/test-macos-config.mjs` → 7 项通过
- `npm run verify` → 类型检查 + lint + 152 项单元测试通过
- `cargo test --manifest-path src-tauri/Cargo.toml` → 20 项通过
- `bash -n` 校验两个 shell 脚本语法通过；工作流 YAML 解析通过
- 合并后的 `tauri.conf.json + tauri.macos.conf.json` 通过 `@tauri-apps/cli` 的 `config.schema.json` 校验

**遗留**

- macOS 产物尚未在真实 macOS 上构建过，首次运行 workflow 时需确认 `macos-14` runner 的 Xcode 与 Rust 目标可用。
- 正式签名与公证未接入，需要 Apple Developer 账号，步骤已写入 `docs/MACOS_BUILD.md`。
