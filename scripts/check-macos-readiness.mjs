#!/usr/bin/env node
/**
 * macOS 构建静态预检（Windows / macOS / Linux 都能跑）。
 *
 * 只读检查，不修改任何文件；在真正调用 macOS 机器构建之前，把「必然失败」
 * 的配置问题在本机拦下来，避免把 CI 额度浪费在拼写错误上。
 *
 * 用法:
 *   node scripts/check-macos-readiness.mjs
 *   npm run check:macos
 */

import { readFileSync, statSync, existsSync, readdirSync } from 'node:fs'
import { join, resolve, dirname, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const TAURI_DIR = join(ROOT, 'src-tauri')
const ICON_DIR = join(TAURI_DIR, 'icons')

// 先登记、最后统一执行：这样即使某个检查是异步的，输出顺序也与源码顺序一致。
const checks = []
function check(name, run) {
  checks.push({ name, run })
}

async function runChecks() {
  const results = []
  for (const { name, run } of checks) {
    try {
      results.push({ ok: true, name, detail: await run() })
    } catch (error) {
      results.push({ ok: false, name, detail: error instanceof Error ? error.message : String(error) })
    }
  }
  return results
}

function fail(message) {
  throw new Error(message)
}

function readJson(path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  try {
    return JSON.parse(text)
  } catch (error) {
    fail(`${relative(ROOT, path)} 不是合法 JSON：${error.message}`)
  }
}

function pngSize(path) {
  const buffer = readFileSync(path)
  const signature = buffer.subarray(0, 8).toString('hex')
  if (signature !== '89504e470d0a1a0a') fail(`${relative(ROOT, path)} 不是 PNG 文件`)
  if (buffer.subarray(12, 16).toString('ascii') !== 'IHDR') fail(`${relative(ROOT, path)} 缺少 IHDR 头`)
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) }
}

/** 解析 .icns 的块结构，确认它真的能被 macOS 读取，而不是改后缀的假文件。 */
function readIcns(path) {
  const buffer = readFileSync(path)
  if (buffer.subarray(0, 4).toString('ascii') !== 'icns') {
    fail(`${relative(ROOT, path)} 魔数不是 icns，macOS 会忽略这个图标`)
  }
  const declared = buffer.readUInt32BE(4)
  if (declared !== buffer.length) {
    fail(`${relative(ROOT, path)} 头部声明长度 ${declared} 与文件大小 ${buffer.length} 不一致`)
  }
  const types = []
  let offset = 8
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii')
    const length = buffer.readUInt32BE(offset + 4)
    if (length < 8 || offset + length > buffer.length) {
      fail(`${relative(ROOT, path)} 中 ${type} 块长度非法（${length}），文件已损坏`)
    }
    types.push(type)
    offset += length
  }
  if (offset !== buffer.length) fail(`${relative(ROOT, path)} 块序列未对齐到文件末尾，文件已损坏`)
  return types
}

const ICNS_REQUIRED = ['ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']

// ── 1. 配置分离：Windows 配置不能被 macOS 打包项污染，反之亦然 ──────────────
const baseConfig = readJson(join(TAURI_DIR, 'tauri.conf.json'))
const macConfigPath = join(TAURI_DIR, 'tauri.macos.conf.json')

check('存在 macOS 平台覆盖配置 src-tauri/tauri.macos.conf.json', () => {
  if (!existsSync(macConfigPath)) fail('缺少 src-tauri/tauri.macos.conf.json，macOS 打包不会产出 .dmg')
  return relative(ROOT, macConfigPath)
})

const macConfig = existsSync(macConfigPath) ? readJson(macConfigPath) : {}

check('Windows 主配置仍只打 NSIS，不引入 app/dmg', () => {
  const targets = baseConfig.bundle?.targets
  const list = Array.isArray(targets) ? targets : [targets]
  if (list.includes('dmg') || list.includes('app')) {
    fail(`tauri.conf.json 的 bundle.targets 含 macOS 目标（${list.join(',')}），Windows 构建会因此报错`)
  }
  if (!list.includes('nsis')) fail('tauri.conf.json 的 bundle.targets 丢了 nsis，Windows 安装包会消失')
  return `targets=${list.join(',')}`
})

check('macOS 覆盖配置只让 Tauri 产出 .app', () => {
  const targets = macConfig.bundle?.targets
  const list = Array.isArray(targets) ? targets : [targets]
  if (!list.includes('app')) fail('tauri.macos.conf.json 的 bundle.targets 缺少 app')
  if (list.includes('dmg')) {
    fail('bundle.targets 不应包含 dmg：dmg 由 scripts/make-macos-dmg.sh 在 ad-hoc 签名后生成，直接让 Tauri 打包会把未签名 .app 装进镜像')
  }
  return `targets=${list.join(',')}`
})

check('dmg 生成脚本存在且先签名后打包', () => {
  const path = join(ROOT, 'scripts', 'make-macos-dmg.sh')
  if (!existsSync(path)) fail('缺少 scripts/make-macos-dmg.sh，构建只会产出 .app')
  const text = readFileSync(path, 'utf8')
  const signAt = text.indexOf('codesign --force')
  const createAt = text.indexOf('hdiutil create')
  if (signAt === -1) fail('make-macos-dmg.sh 没有执行 codesign，Apple Silicon 上未签名 .app 会被判为已损坏')
  if (createAt === -1) fail('make-macos-dmg.sh 没有执行 hdiutil create')
  if (signAt > createAt) fail('make-macos-dmg.sh 必须先签名再打包 dmg，否则镜像内的 .app 签名缺失')
  if (!text.includes('codesign --verify')) fail('make-macos-dmg.sh 签名后必须立刻 codesign --verify 自检')
  return '先 codesign 再 hdiutil create'
})

check('macOS 覆盖配置能被 Tauri schema 接受（合并后校验）', async () => {
  // 与 Tauri CLI 的合并语义一致：数组整体替换，对象逐键深合并
  const merge = (base, override) => {
    if (Array.isArray(override)) return override
    if (override && typeof override === 'object') {
      const result = { ...(base && typeof base === 'object' ? base : {}) }
      for (const key of Object.keys(override)) result[key] = merge(result[key], override[key])
      return result
    }
    return override
  }
  const merged = merge(baseConfig, macConfig)
  const schemaPath = join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'config.schema.json')
  if (!existsSync(schemaPath)) fail('找不到 @tauri-apps/cli 的 config.schema.json，请先 npm ci')
  const { default: Ajv } = await import('ajv')
  // schema 里有 /^[^/\\:*?"<>|]+$/u 这类在严格模式下非法的正则，关掉 unicodeRegExp 才能编译
  const ajv = new Ajv({ strict: false, allowUnionTypes: true, unicodeRegExp: false, validateFormats: false })
  const validate = ajv.compile(readJson(schemaPath))
  if (!validate(merged)) {
    const detail = (validate.errors ?? [])
      .slice(0, 5)
      .map((error) => `${error.instancePath || '/'} ${error.message}`)
      .join('\n')
    fail(`合并后的 macOS 配置不符合 Tauri schema：\n${detail}`)
  }
  return 'schema 校验通过'
})

check('macOS 最低系统版本合法', () => {
  const version = macConfig.bundle?.macOS?.minimumSystemVersion
  if (!version) fail('未设置 bundle.macOS.minimumSystemVersion，Tauri 会回退到 10.13')
  if (!/^\d+(\.\d+){1,2}$/.test(version)) fail(`minimumSystemVersion "${version}" 不是合法版本号`)
  const major = Number(version.split('.')[0])
  if (major < 10 || major > 15) fail(`minimumSystemVersion ${version} 超出合理范围（10.x ~ 15.x）`)
  return version
})

check('macOS 使用 ad-hoc 签名策略（hardenedRuntime 关闭）', () => {
  const hardened = macConfig.bundle?.macOS?.hardenedRuntime
  if (hardened !== false) {
    fail('未签名/临时签名构建必须设置 bundle.macOS.hardenedRuntime = false，否则带 hardened runtime 的 ad-hoc 签名更容易被 Gatekeeper 拒绝')
  }
  if (macConfig.bundle?.macOS?.signingIdentity) {
    fail('tauri.macos.conf.json 不应硬编码 signingIdentity，应由 CI 的 APPLE_SIGNING_IDENTITY 注入')
  }
  return 'hardenedRuntime=false, signingIdentity 由环境变量注入'
})

// ── 2. 图标：macOS 只认 .icns，缺失会退回默认 Tauri 图标 ────────────────────
const iconList = baseConfig.bundle?.icon ?? []

check('bundle.icon 清单包含 icon.icns', () => {
  if (!iconList.some((name) => name.endsWith('.icns'))) {
    fail('tauri.conf.json 的 bundle.icon 没有 icon.icns，打出来的 .app 会显示默认图标')
  }
  return 'icon.icns'
})

check('icon.icns 块结构完整（含 512/1024 尺寸）', () => {
  const path = join(TAURI_DIR, 'icons', 'icon.icns')
  if (!existsSync(path)) fail('缺少 src-tauri/icons/icon.icns')
  const types = readIcns(path)
  const missing = ICNS_REQUIRED.filter((type) => !types.includes(type))
  if (missing.length) fail(`icon.icns 缺少块：${missing.join(', ')}`)
  const size = statSync(path).size
  if (size < 100 * 1024) fail(`icon.icns 只有 ${size} 字节，明显不含高分辨率位图`)
  return `${types.length} 个块，${(size / 1024).toFixed(0)} KB`
})

check('PNG 图标尺寸与声明一致', () => {
  const expected = {
    '32x32.png': [32, 32],
    '128x128.png': [128, 128],
    '128x128@2x.png': [256, 256],
    'icon.png': [512, 512],
  }
  const seen = []
  for (const [name, [width, height]] of Object.entries(expected)) {
    const path = join(ICON_DIR, name)
    if (!existsSync(path)) fail(`缺少 src-tauri/icons/${name}`)
    const actual = pngSize(path)
    if (actual.width !== width || actual.height !== height) {
      fail(`${name} 实际 ${actual.width}x${actual.height}，应为 ${width}x${height}`)
    }
    seen.push(`${name}=${actual.width}px`)
  }
  return seen.join(', ')
})

// ── 3. Rust 侧：Windows 专用代码必须全部被 cfg 隔离 ─────────────────────────
const RUST_DIR = join(TAURI_DIR, 'src')
const CFG_WINDOWS = /#\[cfg\((?:[^)]*\bwindows\b[^)]*|target_os = "windows"[^)]*)\)\]/

function rustFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return rustFiles(path)
    return entry.name.endsWith('.rs') ? [path] : []
  })
}

check('Rust 中 windows_sys / std::os::windows 全部位于 cfg(windows) 分支内', () => {
  const offenders = []
  for (const path of rustFiles(RUST_DIR)) {
    const lines = readFileSync(path, 'utf8').split(/\r?\n/)
    lines.forEach((line, index) => {
      if (!/\bwindows_sys\b|std::os::windows/.test(line)) return
      const indent = line.length - line.trimStart().length
      let guarded = false
      for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
        const candidate = lines[cursor]
        if (!candidate.trim().startsWith('#[')) continue
        const candidateIndent = candidate.length - candidate.trimStart().length
        if (candidateIndent > indent) continue
        guarded = CFG_WINDOWS.test(candidate)
        break
      }
      if (!guarded) offenders.push(`${relative(ROOT, path)}:${index + 1}`)
    })
  }
  if (offenders.length) fail(`以下位置的 Windows API 没有 cfg 隔离，macOS 编译会失败：\n  ${offenders.join('\n  ')}`)
  return '全部已隔离'
})

check('Cargo.toml 把 windows-sys 放在 cfg(windows) 目标依赖下', () => {
  const text = readFileSync(join(TAURI_DIR, 'Cargo.toml'), 'utf8')
  const sectionMatch = /^\[target\.'cfg\(windows\)'\.dependencies\]$/m.exec(text)
  if (!sectionMatch) fail('Cargo.toml 缺少 [target.\'cfg(windows)\'.dependencies] 段，windows-sys 会被无条件链接')
  const section = text.slice(sectionMatch.index + sectionMatch[0].length)
  const nextSection = section.search(/^\[/m)
  const body = nextSection === -1 ? section : section.slice(0, nextSection)
  if (!/windows-sys/.test(body)) fail('windows-sys 不在 cfg(windows) 段内')
  const beforeSection = text.slice(0, sectionMatch.index)
  if (/^windows-sys\s*=/m.test(beforeSection)) fail('windows-sys 同时出现在通用依赖段，macOS 编译会失败')
  return 'windows-sys 仅在 cfg(windows) 段'
})

// ── 4. CI 工作流存在且指向 macOS 目标 ───────────────────────────────────────
check('存在 macOS 构建工作流', () => {
  const path = join(ROOT, '.github', 'workflows', 'macos-build.yml')
  if (!existsSync(path)) fail('缺少 .github/workflows/macos-build.yml，push 后不会自动出包')
  const text = readFileSync(path, 'utf8')
  for (const needle of [
    'runs-on: macos-',
    'universal-apple-darwin',
    'tauri:build:mac',
    'bundle:dmg:mac',
    'verify:macos',
    'actions/upload-artifact',
  ]) {
    if (!text.includes(needle)) fail(`工作流中缺少关键内容：${needle}`)
  }
  return 'macos-build.yml'
})

check('验收脚本存在并覆盖关键验收点', () => {
  const path = join(ROOT, 'scripts', 'macos-acceptance.sh')
  if (!existsSync(path)) fail('缺少 scripts/macos-acceptance.sh，CI 无法产出验收报告')
  const text = readFileSync(path, 'utf8')
  for (const needle of ['codesign --verify', 'hdiutil verify', 'hdiutil attach', 'lipo -archs', 'LSMinimumSystemVersion']) {
    if (!text.includes(needle)) fail(`验收脚本缺少检查：${needle}`)
  }
  return 'scripts/macos-acceptance.sh'
})

check('package.json 暴露 macOS 构建与预检脚本', () => {
  const pkg = readJson(join(ROOT, 'package.json'))
  const scripts = pkg.scripts ?? {}
  const required = ['check:macos', 'tauri:build:mac', 'bundle:dmg:mac', 'verify:macos', 'inspect:macos']
  const missing = required.filter((name) => !scripts[name])
  if (missing.length) fail(`package.json 缺少脚本：${missing.join(', ')}`)
  return required.join(' / ')
})

check('Windows 侧产物检查脚本存在且可解析 dmg / zip', () => {
  const path = join(ROOT, 'scripts', 'inspect-macos-artifact.mjs')
  if (!existsSync(path)) fail('缺少 scripts/inspect-macos-artifact.mjs，Windows 上无法验证下载到的产物')
  const text = readFileSync(path, 'utf8')
  for (const needle of ['readKoly', 'crc32', 'parseMachO', 'readZip', 'com.exam.assistant']) {
    if (!text.includes(needle)) fail(`产物检查脚本缺少能力：${needle}`)
  }
  return 'inspect-macos-artifact.mjs'
})

// ── 输出 ────────────────────────────────────────────────────────────────────
const results = await runChecks()
let failed = 0
for (const item of results) {
  const mark = item.ok ? 'PASS' : 'FAIL'
  if (!item.ok) failed += 1
  console.log(`[${mark}] ${item.name}`)
  if (item.detail) {
    for (const line of String(item.detail).split('\n')) console.log(`       ${line}`)
  }
}

console.log('')
if (failed > 0) {
  console.error(`[check:macos] 失败 ${failed} 项 / 共 ${results.length} 项，先修好再跑 macOS 构建。`)
  process.exit(1)
}
console.log(`[check:macos] OK - ${results.length} 项全部通过，可以交给 macOS runner 打包。`)
