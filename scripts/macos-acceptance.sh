#!/usr/bin/env bash
# macOS 构建产物验收脚本（在 macOS runner 或任意 Mac 上执行）。
#
# 用法:
#   bash scripts/macos-acceptance.sh
#   TARGET_TRIPLE=aarch64-apple-darwin bash scripts/macos-acceptance.sh
#   SKIP_LAUNCH_SMOKE=1 bash scripts/macos-acceptance.sh   # 无图形会话的机器上跳过启动冒烟
#   CAPTURE_MACOS_GUI=1 bash scripts/macos-acceptance.sh # 尝试截取实际 .app 的两个窗口状态
#
# 产物：
#   - 终端逐项输出 PASS / FAIL / WARN / SKIP
#   - 仓库根目录生成 macos-acceptance-report.md（供 CI 归档）
#
# 退出码：有 FAIL 时非 0；只有 WARN 时仍为 0（未签名构建被 Gatekeeper 拒绝属于预期）。

set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_TRIPLE="${TARGET_TRIPLE:-universal-apple-darwin}"
BUNDLE_DIR="$ROOT/src-tauri/target/$TARGET_TRIPLE/release/bundle"
REPORT="$ROOT/macos-acceptance-report.md"
SCREENSHOTS="$ROOT/macos-screenshots"
EXPECTED_IDENTIFIER="com.exam.assistant"
# 用相对路径 + cd 读取版本号：Git Bash 与 MSYS 下 $ROOT 的 /e/... 形式 Node 解析不了
PKG_VERSION="$(cd "$ROOT" && node -p "require('./package.json').version" 2>/dev/null || echo unknown)"

ROWS=()
FAILURES=0
WARNINGS=0

record() {
  # $1=状态 $2=检查项 $3=详情
  local status="$1" name="$2" detail="${3:-}"
  ROWS+=("| $status | $name | ${detail//|/\\|} |")
  case "$status" in
    PASS) printf '[PASS] %s%s\n' "$name" "${detail:+ — $detail}" ;;
    WARN)
      WARNINGS=$((WARNINGS + 1))
      printf '[WARN] %s%s\n' "$name" "${detail:+ — $detail}"
      ;;
    SKIP) printf '[SKIP] %s%s\n' "$name" "${detail:+ — $detail}" ;;
    *)
      FAILURES=$((FAILURES + 1))
      printf '[FAIL] %s%s\n' "$name" "${detail:+ — $detail}"
      ;;
  esac
}

first_match() { find "$1" -maxdepth 1 -name "$2" 2>/dev/null | head -n 1; }

echo "== 别卷 macOS 产物验收 =="
echo "target: $TARGET_TRIPLE"
echo "bundle: $BUNDLE_DIR"
echo

# ── 定位产物 ────────────────────────────────────────────────────────────────
APP_PATH="$(first_match "$BUNDLE_DIR/macos" '*.app')"
DMG_PATH="$(first_match "$BUNDLE_DIR/dmg" '*.dmg')"

if [[ -z "$APP_PATH" ]]; then
  record FAIL ".app 产物存在" "未在 $BUNDLE_DIR/macos 找到 .app"
else
  record PASS ".app 产物存在" "$(basename "$APP_PATH")"
fi

if [[ -z "$DMG_PATH" ]]; then
  record FAIL ".dmg 产物存在" "未在 $BUNDLE_DIR/dmg 找到 .dmg"
else
  record PASS ".dmg 产物存在" "$(basename "$DMG_PATH")"
fi

# ── .app 结构 ───────────────────────────────────────────────────────────────
EXECUTABLE=""
EXEC_PATH=""
if [[ -n "$APP_PATH" ]]; then
  PLIST="$APP_PATH/Contents/Info.plist"
  if [[ -f "$PLIST" ]]; then
    record PASS "Info.plist 存在" "Contents/Info.plist"
  else
    record FAIL "Info.plist 存在" "缺少 Contents/Info.plist"
  fi

  plist_value() { /usr/libexec/PlistBuddy -c "Print :$1" "$PLIST" 2>/dev/null || true; }

  BUNDLE_ID="$(plist_value CFBundleIdentifier)"
  if [[ "$BUNDLE_ID" == "$EXPECTED_IDENTIFIER" ]]; then
    record PASS "CFBundleIdentifier" "$BUNDLE_ID"
  else
    record FAIL "CFBundleIdentifier" "期望 $EXPECTED_IDENTIFIER，实际 '${BUNDLE_ID:-<空>}'"
  fi

  SHORT_VERSION="$(plist_value CFBundleShortVersionString)"
  if [[ "$SHORT_VERSION" == "$PKG_VERSION" ]]; then
    record PASS "CFBundleShortVersionString" "$SHORT_VERSION"
  else
    record FAIL "CFBundleShortVersionString" "期望 $PKG_VERSION，实际 '${SHORT_VERSION:-<空>}'"
  fi

  MIN_SYSTEM="$(plist_value LSMinimumSystemVersion)"
  if [[ "$MIN_SYSTEM" == "11.0" ]]; then
    record PASS "LSMinimumSystemVersion" "$MIN_SYSTEM"
  else
    record WARN "LSMinimumSystemVersion" "期望 11.0，实际 '${MIN_SYSTEM:-<空>}'（Tauri 默认 10.13）"
  fi

  ICON_FILE="$(plist_value CFBundleIconFile)"
  if [[ "$ICON_FILE" == *icns* ]]; then
    record PASS "CFBundleIconFile" "$ICON_FILE"
  else
    record FAIL "CFBundleIconFile" "未指向 icns 图标，Finder 会显示默认图标"
  fi

  if /usr/libexec/PlistBuddy -c "Print :NSHighResolutionCapable" "$PLIST" 2>/dev/null | grep -qi true; then
    record PASS "NSHighResolutionCapable" "true"
  else
    record WARN "NSHighResolutionCapable" "未开启，Retina 下界面会发虚"
  fi

  ICON_RES="$(first_match "$APP_PATH/Contents/Resources" '*.icns')"
  if [[ -n "$ICON_RES" ]]; then
    record PASS "图标资源已打入 .app" "$(basename "$ICON_RES") ($(du -h "$ICON_RES" | cut -f1))"
  else
    record FAIL "图标资源已打入 .app" "Contents/Resources 下没有 .icns"
  fi

  EXECUTABLE="$(plist_value CFBundleExecutable)"
  EXEC_PATH="$APP_PATH/Contents/MacOS/$EXECUTABLE"
  if [[ -n "$EXECUTABLE" && -x "$EXEC_PATH" ]]; then
    record PASS "主程序可执行" "Contents/MacOS/$EXECUTABLE"
  else
    record FAIL "主程序可执行" "缺少可执行文件 Contents/MacOS/${EXECUTABLE:-<空>}"
    EXEC_PATH=""
  fi

  if [[ -n "$EXEC_PATH" ]]; then
    ARCHS="$(lipo -archs "$EXEC_PATH" 2>/dev/null || echo unknown)"
    if [[ "$TARGET_TRIPLE" == "universal-apple-darwin" ]]; then
      if [[ "$ARCHS" == *arm64* && "$ARCHS" == *x86_64* ]]; then
        record PASS "二进制架构（universal）" "$ARCHS"
      else
        record FAIL "二进制架构（universal）" "期望 arm64 + x86_64，实际 '$ARCHS'"
      fi
    elif [[ "$ARCHS" == *arm64* || "$ARCHS" == *x86_64* ]]; then
      record PASS "二进制架构" "$ARCHS"
    else
      record FAIL "二进制架构" "无法识别：'$ARCHS'"
    fi

    if otool -L "$EXEC_PATH" 2>/dev/null | grep -q 'WebKit.framework'; then
      record PASS "链接系统 WebKit" "使用系统 WebView，无需捆绑 Chromium"
    else
      record WARN "链接系统 WebKit" "未检测到 WebKit 链接，界面可能无法渲染"
    fi
  fi

  # 签名：未配置证书时是 ad-hoc，codesign 校验仍应通过
  if codesign --verify --deep --strict "$APP_PATH" >/dev/null 2>&1; then
    record PASS "codesign 完整性校验" "--verify --deep --strict 通过"
  else
    record FAIL "codesign 完整性校验" "签名损坏或未签名，用户打开会直接报错"
  fi

  SIGN_INFO="$(codesign -dv "$APP_PATH" 2>&1 || true)"
  if grep -qi 'Signature=adhoc' <<<"$SIGN_INFO"; then
    record WARN "签名类型" "ad-hoc（未公证），首次打开需右键「打开」或 xattr 放行"
  elif grep -qi 'Authority=Developer ID Application' <<<"$SIGN_INFO"; then
    record PASS "签名类型" "Developer ID Application（可公证）"
  else
    record WARN "签名类型" "$(grep -i 'Signature=' <<<"$SIGN_INFO" | head -n 1)"
  fi

  # Gatekeeper 评估：ad-hoc 必然被拒，这是预期结果，不算失败
  if spctl -a -t exec -vv "$APP_PATH" >/tmp/spctl.out 2>&1; then
    record PASS "Gatekeeper 评估" "系统接受该 .app"
  else
    record WARN "Gatekeeper 评估" "被拒绝（未签名/未公证的正常表现）：$(head -n 1 /tmp/spctl.out)"
  fi

  # 隔离属性：CI 构建产物不应带 com.apple.quarantine
  if xattr -p com.apple.quarantine "$APP_PATH" >/dev/null 2>&1; then
    record WARN "产物无隔离属性" "构建产物带有 com.apple.quarantine，分发前应清除"
  else
    record PASS "产物无隔离属性" "无 com.apple.quarantine"
  fi
fi

# ── .dmg ────────────────────────────────────────────────────────────────────
MOUNT_POINT=""
if [[ -n "$DMG_PATH" ]]; then
  record PASS ".dmg 体积" "$(basename "$DMG_PATH") $(du -h "$DMG_PATH" | cut -f1)"

  if hdiutil verify "$DMG_PATH" >/dev/null 2>&1; then
    record PASS "hdiutil verify" "镜像校验和正确"
  else
    record FAIL "hdiutil verify" "镜像损坏，用户双击会提示无法打开"
  fi

  MOUNT_POINT="$(mktemp -d /tmp/biejuan-dmg.XXXXXX)"
  if hdiutil attach "$DMG_PATH" -nobrowse -readonly -mountpoint "$MOUNT_POINT" >/dev/null 2>&1; then
    record PASS "dmg 可挂载" "$MOUNT_POINT"

    MOUNTED_APP="$(first_match "$MOUNT_POINT" '*.app')"
    if [[ -n "$MOUNTED_APP" ]]; then
      record PASS "dmg 内含 .app" "$(basename "$MOUNTED_APP")"
      if codesign --verify --deep --strict "$MOUNTED_APP" >/dev/null 2>&1; then
        record PASS "dmg 内 .app 签名完好" "挂载后仍通过 codesign 校验"
      else
        record FAIL "dmg 内 .app 签名完好" "挂载后签名校验失败（打包过程破坏了签名）"
      fi
    else
      record FAIL "dmg 内含 .app" "挂载后根目录没有 .app"
    fi

    if [[ -L "$MOUNT_POINT/Applications" ]]; then
      record PASS "dmg 内含 Applications 快捷方式" "用户可直接拖入"
    else
      record WARN "dmg 内含 Applications 快捷方式" "缺少拖拽目标，用户需手动打开 Finder"
    fi
  else
    record FAIL "dmg 可挂载" "hdiutil attach 失败"
  fi
fi

capture_result='应用未成功启动，未执行截图'
if [[ "${CAPTURE_MACOS_GUI:-0}" == "1" ]]; then
  # 清除上次预览，不把旧截图当成这次运行的结果。
  if ! (mkdir -p "$SCREENSHOTS" && rm -f "$SCREENSHOTS/home.png" "$SCREENSHOTS/document-conversion.png"); then
    capture_result='无法准备截图目录'
  fi
fi

# ── 运行时冒烟：启动 .app 观察进程存活 ──────────────────────────────────────
if [[ -n "$EXEC_PATH" && -x "$EXEC_PATH" ]]; then
  if [[ "${SKIP_LAUNCH_SMOKE:-0}" == "1" ]]; then
    record SKIP "启动冒烟" "SKIP_LAUNCH_SMOKE=1"
  else
    "$EXEC_PATH" >/tmp/biejuan-launch.log 2>&1 &
    LAUNCH_PID=$!
    sleep 8
    if kill -0 "$LAUNCH_PID" 2>/dev/null; then
      record PASS "启动冒烟（8 秒存活）" "pid $LAUNCH_PID 仍在运行"
      if [[ "${CAPTURE_MACOS_GUI:-0}" == "1" && "$capture_result" != '无法准备截图目录' ]]; then
        if capture_result="$(xcrun swift "$ROOT/scripts/capture-macos-gui.swift" "$LAUNCH_PID" "$SCREENSHOTS" 2>&1)"; then
          capture_result='截图工具未返回对应的有效 PNG'
        else
          capture_result="$(printf '%s\n' "$capture_result" | tail -n 5 | tr '\n' ' ')"
          capture_result="${capture_result:-截图工具执行失败}"
        fi
      fi
      kill "$LAUNCH_PID" 2>/dev/null || true
      wait "$LAUNCH_PID" 2>/dev/null || true
    else
      wait "$LAUNCH_PID" 2>/dev/null
      LAUNCH_LOG="$(head -n 20 /tmp/biejuan-launch.log | tr '\n' ' ')"
      # 进程崩溃/panic 是真实缺陷；无图形会话导致窗口创建失败只算警告
      if grep -qiE 'panic|error while running tauri application|thread .* panicked' /tmp/biejuan-launch.log; then
        record FAIL "启动冒烟（8 秒存活）" "进程崩溃：$LAUNCH_LOG"
      else
        record WARN "启动冒烟（8 秒存活）" "进程已退出（可能是无图形会话）：$LAUNCH_LOG"
      fi
    fi
  fi
else
  record SKIP "启动冒烟" "没有可执行文件"
fi

if [[ "${CAPTURE_MACOS_GUI:-0}" == "1" ]]; then
  if [[ "${SKIP_LAUNCH_SMOKE:-0}" == "1" ]]; then
    record SKIP 'GUI 截图' '启动冒烟已显式关闭'
  else
    for screenshot in home.png document-conversion.png; do
      label='GUI 截图：文档转换'
      [[ "$screenshot" == 'home.png' ]] && label='GUI 截图：首页'
      if [[ "$capture_result" != '无法准备截图目录' && -s "$SCREENSHOTS/$screenshot" ]]; then
        record PASS "$label" "macos-screenshots/$screenshot"
      else
        record WARN "$label" "$capture_result"
      fi
    done
  fi
else
  record SKIP 'GUI 截图' '仅在手动验收启用 CAPTURE_MACOS_GUI 时采集'
fi

# 卸载镜像
if [[ -n "$MOUNT_POINT" && -d "$MOUNT_POINT" ]]; then
  hdiutil detach "$MOUNT_POINT" >/dev/null 2>&1 || hdiutil detach "$MOUNT_POINT" -force >/dev/null 2>&1 || true
  rmdir "$MOUNT_POINT" 2>/dev/null || true
fi

# ── 校验和 ──────────────────────────────────────────────────────────────────
CHECKSUMS=""
if [[ -n "$DMG_PATH" ]]; then
  CHECKSUMS="$(shasum -a 256 "$DMG_PATH" | awk '{print $1}')"
fi

# ── 报告 ────────────────────────────────────────────────────────────────────
{
  echo "# macOS 构建验收报告"
  echo
  echo "- 生成时间：$(date -u '+%Y-%m-%d %H:%M:%S UTC')"
  echo "- 目标架构：\`$TARGET_TRIPLE\`"
  echo "- 应用版本：\`$PKG_VERSION\`"
  echo "- 运行环境：$(sw_vers -productVersion 2>/dev/null || echo unknown) / $(uname -m)"
  echo "- .app：\`${APP_PATH:-未产出}\`"
  echo "- .dmg：\`${DMG_PATH:-未产出}\`"
  if [[ -n "$CHECKSUMS" ]]; then
    echo "- .dmg SHA-256：\`$CHECKSUMS\`"
  fi
  echo
  echo "## 逐项结果"
  echo
  echo "| 结果 | 检查项 | 详情 |"
  echo "| --- | --- | --- |"
  if (( ${#ROWS[@]} > 0 )); then
    printf '%s\n' "${ROWS[@]}"
  fi
  echo
  echo "## 汇总"
  echo
  echo "- 失败：$FAILURES"
  echo "- 警告：$WARNINGS"
  echo "- 合计：${#ROWS[@]} 项"
  echo
  if ((FAILURES == 0)); then
    echo '> 结论：自动验收无失败。GUI 预览是否完成以单独检查项为准；未公证构建的首次打开仍需在 Mac 上人工验证。'
  else
    echo "> 结论：存在 $FAILURES 项失败，不要发布。"
  fi
} >"$REPORT"

echo
echo "== 汇总：失败 $FAILURES 项，警告 $WARNINGS 项，共 ${#ROWS[@]} 项 =="
echo "报告：$REPORT"

if ((FAILURES > 0)); then
  exit 1
fi
