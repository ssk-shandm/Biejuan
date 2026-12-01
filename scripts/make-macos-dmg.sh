#!/usr/bin/env bash
# 从已签名（或待签名）的 .app 生成 macOS 磁盘映像（.dmg）。
#
# 为什么不用 `tauri build --bundles dmg`：
#   1. 未配置 Developer ID 时 Tauri 不会对 .app 做 ad-hoc 签名，Apple Silicon 上
#      未封装的 bundle 会被系统判为「已损坏」；
#   2. 先单独产出 .app、签名并验证，再打 dmg，能保证 dmg 里的 .app 签名完好，
#      也避免 dmg 打包失败时白跑一次 Rust 编译。
#
# 用法:
#   bash scripts/make-macos-dmg.sh
#   TARGET_TRIPLE=aarch64-apple-darwin bash scripts/make-macos-dmg.sh
#
# 输出:
#   src-tauri/target/<triple>/release/bundle/dmg/<产品名>_<版本>_<架构>.dmg

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_TRIPLE="${TARGET_TRIPLE:-universal-apple-darwin}"
BUNDLE_DIR="$ROOT/src-tauri/target/$TARGET_TRIPLE/release/bundle"
APP_DIR="$BUNDLE_DIR/macos"
DMG_DIR="$BUNDLE_DIR/dmg"

PRODUCT_NAME="$(cd "$ROOT" && node -p "require('./src-tauri/tauri.conf.json').productName")"
VERSION="$(cd "$ROOT" && node -p "require('./package.json').version")"

case "$TARGET_TRIPLE" in
  universal-apple-darwin) ARCH_LABEL="universal" ;;
  aarch64-apple-darwin) ARCH_LABEL="aarch64" ;;
  x86_64-apple-darwin) ARCH_LABEL="x64" ;;
  *) ARCH_LABEL="$TARGET_TRIPLE" ;;
esac

APP_PATH="$(find "$APP_DIR" -maxdepth 1 -name '*.app' 2>/dev/null | head -n 1 || true)"
if [[ -z "$APP_PATH" ]]; then
  echo "找不到 .app：$APP_DIR（先执行 npm run tauri:build:mac）" >&2
  exit 1
fi

echo "== 生成 dmg =="
echo "app:  $APP_PATH"
echo "dmg:  $DMG_DIR"

# 签名：有 Developer ID 就正式签，没有就 ad-hoc 签（保证 Apple Silicon 可启动）
SIGN_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
if [[ "$SIGN_IDENTITY" == "-" ]]; then
  echo "签名：ad-hoc（未配置 Developer ID，用户首次打开需手动放行）"
else
  echo "签名：$SIGN_IDENTITY"
fi

codesign --force --sign "$SIGN_IDENTITY" --timestamp=none "$APP_PATH"
codesign --verify --deep --strict --verbose=2 "$APP_PATH"

STAGE="$(mktemp -d /tmp/biejuan-dmg-stage.XXXXXX)"
trap 'rm -rf "$STAGE"' EXIT

# 用 ditto 而不是 cp -R，保留资源分支、扩展属性与符号链接，避免破坏签名
ditto "$APP_PATH" "$STAGE/$(basename "$APP_PATH")"
ln -s /Applications "$STAGE/Applications"

mkdir -p "$DMG_DIR"
DMG_PATH="$DMG_DIR/${PRODUCT_NAME}_${VERSION}_${ARCH_LABEL}.dmg"
rm -f "$DMG_PATH"

# UDZO = 压缩只读镜像，体积最小，hdiutil verify 可校验
hdiutil create \
  -volname "$PRODUCT_NAME" \
  -srcfolder "$STAGE" \
  -fs HFS+ \
  -format UDZO \
  -ov \
  "$DMG_PATH" >/dev/null

hdiutil verify "$DMG_PATH" >/dev/null
# 校验文件里只写文件名，用户下载到任意目录都能直接 `shasum -a 256 -c`
(
  cd "$DMG_DIR"
  shasum -a 256 "$(basename "$DMG_PATH")" | tee "$(basename "$DMG_PATH").sha256"
)

echo "完成：$DMG_PATH ($(du -h "$DMG_PATH" | cut -f1))"
