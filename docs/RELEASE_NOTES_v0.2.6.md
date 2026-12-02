## 更新摘要

- 新增 macOS 通用测试安装包，同时支持 Apple Silicon 和 Intel Mac。
- 重新构建 Windows x64 NSIS 安装包，保留文档拖拽导入和已有数据目录。

## 详细更新

- Windows 与 macOS 从同一版本源码构建。macOS 打包后检查镜像完整性、签名、挂载和启动，并用产物检查器复验。
- macOS 的更新入口引导至 GitHub Releases 手动下载，不会尝试运行 Windows 安装程序。

## 安装与注意事项

- **Windows x64**：下载 `biejuan-0.2.6-x64-setup.exe`，需要 WebView2。安装器未做 Authenticode 签名，系统可能提示未知发布者。
- **macOS 测试版**：下载通用 `.dmg`，将「别卷」拖入「应用程序」。最低系统版本设为 macOS 11.0；构建验收不等于已在所有支持版本或两种架构上试装。
- Mac 包为 ad-hoc 签名，**没有 Developer ID 签名或 Apple 公证**，Gatekeeper 可能阻止首次打开。仅在确认下载来自本 Release 且校验和一致时，参阅 [Apple 的单个应用打开说明](https://support.apple.com/guide/mac-help/open-a-mac-app-from-an-unidentified-developer-mh40616/mac)。若系统报告恶意软件，不要继续。
- 安装前请在「题库资源」导出全量备份。未更改应用标识、题库格式或用户数据目录。
- 下载后可使用 Release 中对应的 `.sha256` 文件核对安装包完整性；校验和不是发布者签名。
