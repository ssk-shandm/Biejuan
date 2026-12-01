#!/usr/bin/env node
/**
 * 构建 macOS .app（必须在 macOS 上执行）。
 *
 * 只产 .app，不产 .dmg：dmg 交给 scripts/make-macos-dmg.sh 在 ad-hoc 签名之后再打包，
 * 这样镜像里的 .app 签名一定完好（Apple Silicon 上未签名 bundle 会被系统判为「已损坏」）。
 *
 * 用法:
 *   node scripts/build-macos.mjs                       # universal（默认）
 *   TARGET_TRIPLE=aarch64-apple-darwin node scripts/build-macos.mjs
 */

import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const TARGET = process.env.TARGET_TRIPLE || 'universal-apple-darwin'

if (process.platform !== 'darwin') {
  console.error(`[build:macos] 当前平台是 ${process.platform}，Tauri 无法交叉编译出可用的 macOS 包。`)
  console.error('[build:macos] 请在 macOS 上执行，或使用 .github/workflows/macos-build.yml 的 GitHub runner。')
  process.exit(1)
}

const args = [join(ROOT, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', '--target', TARGET, '--bundles', 'app']
console.log(`[build:macos] tauri build --target ${TARGET} --bundles app`)

const result = spawnSync(process.execPath, args, { cwd: ROOT, env: process.env, stdio: 'inherit' })
if (result.error) {
  console.error(`[build:macos] 启动 Tauri CLI 失败：${result.error.message}`)
  process.exit(1)
}
process.exitCode = result.status ?? 1
