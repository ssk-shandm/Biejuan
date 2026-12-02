# 别卷：macOS 打包与验收指南

仓库根目录保留 [README](../README.md)；Windows 与 Android 见 [打包与更新指南](TAURI_GUIDE.md)。本文只覆盖 macOS 的 `.app` / `.dmg` 产出与验收。

## 结论先行

- **Windows 机器无法直接编译 macOS 包。** Tauri 的 macOS 打包必须调用 `codesign`、`hdiutil`、`iconutil`、`lipo` 等只有 macOS 才有的工具，交叉编译只能产出无法签名、无法打包的裸二进制。因此本项目用 GitHub 托管的 macOS runner 出包。
- 本机（Windows）能做的只有两件事：**静态预检**（`npm run check:macos`）和**前端与 Rust 测试**（`npm run verify` / `npm run test:rust`）。两者都通过，才有必要占用 macOS runner 的时间。
- 默认构建使用 **ad-hoc 签名、未公证**；通过云端验收不等于通过 Finder 首次打开流程（见文末）。

## 产物

| 文件 | 说明 |
| --- | --- |
| `别卷_<版本>_universal.dmg` | 通用二进制（Apple Silicon + Intel），推荐分发这个 |
| `别卷_<版本>_universal.dmg.sha256` | 校验和，用户可 `shasum -a 256 -c` 验证 |
| `别卷-macos-app.zip` | 已签名 `.app` 的压缩包，供不使用 dmg 的场景 |
| `macos-acceptance-report.md` | 逐项验收结果（PASS / WARN / FAIL / SKIP） |
| `macos-screenshots/home.png`、`macos-screenshots/document-conversion.png` | 手动验收时按图形环境采集，可直接在 Windows 查看 |

下载后在 Windows 上复核：

```bash
npm run inspect:macos -- <下载目录>
```

最低系统版本为 **macOS 11.0**（`bundle.macOS.minimumSystemVersion`）。若要支持 10.15，改成 `10.15` 即可，但 Tauri 的 WKWebView 相关 API 在 10.15 上不完整，不建议。

## 为什么 .dmg 不交给 Tauri 打包

`tauri build --bundles dmg` 会在未配置 Developer ID 时跳过签名，直接把未封装的 `.app` 塞进镜像。Apple Silicon 要求所有可执行代码至少有 ad-hoc 签名，否则系统会报「应用已损坏，无法打开」。所以流水线拆成两步：

1. `npm run tauri:build:mac` → 只产 `.app`；
2. `npm run bundle:dmg:mac` → 先 `codesign --force --sign -`（或 Developer ID），`codesign --verify` 通过后再 `hdiutil create`。

这样 dmg 里的 `.app` 签名一定完好，验收脚本也能在挂载后复验。

## 在 Windows 上做的准备

```bash
npm ci
npm run check:macos   # 14 项静态预检：配置分离、icns 块结构、PNG 尺寸、Rust cfg 隔离、CI 工作流
npm run verify        # 类型检查 + lint + 145 项单元测试
npm run test:rust     # 20 项 Rust 测试（Windows 上跑，验证 Windows 分支没被改坏）
```

`check:macos` 只读，不修改任何文件。它拦的是「一定会在 macOS 上失败」的问题：图标缺块、`bundle.targets` 混入平台专属项、Windows API 漏了 `#[cfg]`、工作流步骤顺序错乱。

## 在 GitHub 上出包

### 手动触发

先将工作流提交到 GitHub 仓库的默认分支。进入 Actions → **macOS Build** → Run workflow（使用 `macos-15` 构建机）：

- `target`：默认 `universal-apple-darwin`（Intel + Apple Silicon）。只想给 M 系列出包可选 `aarch64-apple-darwin`，体积更小、构建更快。
- `skip_verify`：仅排查构建问题时勾选，正常发布不要勾。
- `capture_gui`：默认开启。尝试从该次构建的 `.app` 采集「首页」和「文档转换」，只截该应用的窗口，不截整个桌面。无需设置 AI 密钥或导入文件。

默认目标跑完后，在对应 Actions 运行页的 Artifacts 里下载 `biejuan-macos-universal-apple-darwin`。手动验收不会创建标签或 GitHub Release。

### 打标签自动发版

```bash
git tag v0.2.6
git push origin v0.2.6
```

标签触发时，dmg、sha256 和验收报告会自动挂到对应的 GitHub Release。发布前记得同步 `package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`、`src/config/appInfo.ts` 的版本号——`scripts/test-release-baseline.mjs` 会拦住不一致。

## 在 Mac 上本地构建（可选）

```bash
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
npm run check:macos
npm run tauri:build:mac      # 产出 .app
npm run bundle:dmg:mac       # ad-hoc 签名 + 打包 dmg
npm run verify:macos         # 逐项验收，生成 macos-acceptance-report.md
```

单架构构建：

```bash
TARGET_TRIPLE=aarch64-apple-darwin npm run tauri:build:mac
TARGET_TRIPLE=aarch64-apple-darwin npm run bundle:dmg:mac
TARGET_TRIPLE=aarch64-apple-darwin npm run verify:macos
```

无图形会话的机器（SSH、CI 无窗口）可加 `SKIP_LAUNCH_SMOKE=1` 跳过启动冒烟。

## 验收清单

验收分三层：macOS 构建机自动验收、Windows 对下载文件的静态复核、Mac 上的手动安装验收。

### 第一层：CI 自动验收（真 Mac，权威）

`scripts/macos-acceptance.sh` 自动检查以下项目，全部 PASS 或仅有预期的 WARN 才算通过：

| 类别 | 检查项 |
| --- | --- |
| 产物 | `.app` 与 `.dmg` 均存在 |
| 身份 | `CFBundleIdentifier` = `com.exam.assistant`；`CFBundleShortVersionString` 与 `package.json` 一致 |
| 系统 | `LSMinimumSystemVersion` = 11.0；`NSHighResolutionCapable` = true |
| 图标 | `CFBundleIconFile` 指向 icns，`Contents/Resources` 内确有 `.icns` |
| 架构 | `lipo -archs` 同时含 `arm64` 与 `x86_64`（universal 构建） |
| 运行时 | 链接系统 `WebKit.framework`（说明用的是系统 WebView，没有捆绑 Chromium） |
| 签名 | `codesign --verify --deep --strict` 通过；签名类型为 ad-hoc 或 Developer ID |
| 隔离 | 产物无 `com.apple.quarantine` 属性 |
| 镜像 | `hdiutil verify` 通过；可挂载；挂载后 `.app` 签名仍完好；含 `Applications` 快捷方式 |
| 冒烟 | 直接执行 `.app` 内二进制，8 秒后进程仍存活（崩溃或 panic 记 FAIL） |
| GUI 预览 | 单独报告首页和文档转换页的截图结果；需要图形会话、辅助功能与屏幕录制权限。不满足时标记 WARN，不把进程存活视为 GUI 通过 |

`spctl` 拒绝 ad-hoc 构建是预期行为，脚本记为 WARN 而非 FAIL。

结果写在 `macos-acceptance-report.md`，随 artifact 一起下载。
未启用截图（包括标签构建）时记为 SKIP。首页成功、文档转换页截图失败时，仍保留首页。

### 第二层：下载后在 Windows 上复核（不需要 Mac）

CI 通过只说明「构建机上那一刻是对的」。你实际下载到的文件可能被网络截断、被代理篡改、或者下错版本。这一层验证的就是**你手里这个文件**。

```bash
# 把 dmg 和 .sha256 放进同一个目录，然后：
npm run inspect:macos -- dist/macos

# 或指定单个文件
npm run inspect:macos -- dist/macos/别卷_0.2.5_universal.dmg
```

脚本做的是真正的二进制解析，不是查文件大小：

| 检查 | 怎么做的 | 能发现什么 |
| --- | --- | --- |
| sha256 | 与同名 `.sha256` 比对 | 下载被截断、被代理替换 |
| dmg 结构 | 读末尾 512 字节的 `koly` 块 | 文件被截断（最典型的下载失败） |
| 完整性 | 有数据叉 CRC32 时重算并比对；主 CRC32 单独按分区校验值复算 | 不把主校验和当作数据叉校验和；缺少数据叉 CRC32 时，核对 `.sha256` 并以 Mac 的 `hdiutil verify` 为准 |
| 分区表 | 读取 XML plist 的全部 `blkx` 条目，检查各条目的 `mish` 块头及扇区总数 | 镜像结构损坏 |
| 卷头 | 解压首个 chunk，读偏移 1024 的卷签名 | 里面确实是一个 HFS+ 卷 |
| 架构 | 解析 Mach-O fat 头 | 是不是真的 universal（arm64 + x86_64） |
| WebView | 读 `LC_LOAD_DYLIB` 列表 | 是否链接系统 WebKit（而非捆绑 Chromium） |
| 身份 | 解析 `Info.plist`（XML / binary 都支持） | identifier、版本、最低系统、图标声明 |
| 图标 | 校验 icns 块序列完整性 | 图标是否真被打进 `.app` |
| 签名 | 检查 `_CodeSignature/CodeResources` 是否存在 | 是否漏签 |
| 数据泄漏 | 扫描 zip 条目名 | 是否误打包题库 / 题目图片 / 错题本 |

输出示例：

```
== 别卷_0.2.5_universal.dmg ==
[PASS] sha256 校验 — 3f9a1c2b8d4e5f60… 与 .sha256 一致
[PASS] dmg 体积 — 18.4 MB
[PASS] koly 尾部结构 — version=4，声明 40960 个扇区
[PASS] 数据叉边界 — 偏移 0，长度 18.2 MB
[PASS] 数据叉 CRC32 — 5b3c9e21 与镜像记录一致
[PASS] blkx 分区表 — 3 个分区，12 个 chunk，扇区数一致
[PASS] 主 CRC32 — 16fff2f3 与分区校验值一致
[PASS] HFS+ 卷头 — H+（卷名 别卷）

[inspect:macos] OK - 8 项通过（0 项需在 Mac 上复核）。
```

**这一层仍然替代不了真机**：Finder 双击、安装拖放、Gatekeeper 弹窗和安装后数据，需要在 Mac 上手动验。CI 报告记录自动验证结果；若有应用窗口截图，可以从 Windows 复核截图中对应页面的呈现。

### 第三层：手动验收（有 Mac 时做一次）

1. 双击 dmg，把「别卷」拖进「应用程序」；
2. 首次打开会被拦，右键 → 打开 → 确认；
3. 确认主界面能渲染（不是白屏）——白屏通常意味着 WebView 资源路径不对；
4. 设置 → 题库资源，确认能打开目录、能导入一个题库；
5. 退出后重新打开，确认题库和错题本还在（数据落在 `~/Library/Application Support/com.exam.assistant/`）；
6. 设置 → 检查更新，确认提示的是「前往 Release 下载 .dmg」而不是「下载并安装」。


## 用户首次打开被拦截

未公证的构建在 macOS 上会提示「无法验证开发者」或「已损坏」。给用户的两个方案：

1. 「访达」里右键点击 `别卷.app` → **打开** → 再次确认「打开」；
2. 或执行一次：

```bash
xattr -dr com.apple.quarantine /Applications/别卷.app
```

Release 说明里已经写好这两段（见 `.github/workflows/macos-build.yml` 的 `body`）。

## 以后要正式签名 + 公证

需要 Apple Developer Program 账号（99 USD/年），然后：

1. 导出 `Developer ID Application` 证书为 `.p12`，转 base64 存进仓库 Secrets；
2. 在 `macos-build.yml` 里加一步导入证书（`security create-keychain` → `security import`）；
3. 把 `APPLE_SIGNING_IDENTITY` 设为证书的完整名称（例如 `Developer ID Application: Name (TEAMID)`）；
4. 补 `APPLE_ID`、`APPLE_PASSWORD`（App 专用密码）、`APPLE_TEAM_ID`，并让 Tauri 走公证（`tauri build` 会自动读取这几个环境变量）。

在此之前，仓库不保存任何证书或口令。`.gitignore` 已覆盖 `*.pem`、`*.key`、`*.crt`。

## 已知边界

- **自动更新在 macOS 上不可用**：`useVersion` 通过 `canAutoInstall` 判断平台，macOS 只引导用户去 Release 下载 dmg，不会尝试执行 NSIS 安装包。
- **跨端数据迁移不支持**：备份文件带 `runtime` 字段，Windows 与 macOS 之间不能直接恢复（`fullBackup.ts` 的既有约束），macOS 端沿用同一套本地数据目录 `~/Library/Application Support/com.exam.assistant/`。
- **未做 macOS 专属 UI 适配**：窗口使用系统默认标题栏，没有接入 macOS 的 `titleBarStyle`、全屏按钮与菜单栏。若后续要做，记在 [路线文档](ROADMAP_0.2_TO_1.0.md)。
