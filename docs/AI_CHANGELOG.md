# AI 更新记录

记录每次由 AI 协助完成的改动，便于回溯与回滚。最新在最上面。

格式约定：

- 每条记录包含：日期、阶段（前期准备 / Bug 优化 / 项目迭代 / 添加功能 / 删除功能）、目的、涉及文件、核心变更、验证结果。
- 只记录已经落地的改动；尚未确认的想法写入 [TODO](../docs/ROADMAP_0.2_TO_1.0.md)。
- 提交与推送需单独确认，不在本文件内自动执行。

---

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
