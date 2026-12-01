import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { test } from 'node:test'

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8')
const json = path => JSON.parse(read(path).replace(/^\uFEFF/, ''))

test('macOS 覆盖配置只在 macOS 生效，且不污染 Windows 打包目标', () => {
  const base = json('src-tauri/tauri.conf.json')
  const mac = json('src-tauri/tauri.macos.conf.json')

  // Windows 主配置必须保持只打 NSIS，否则 Windows 构建会因为找不到 dmg 工具链而失败
  const baseTargets = [].concat(base.bundle.targets)
  assert.deepEqual(baseTargets, ['nsis'], 'Windows 主配置的 bundle.targets 必须仍然是 nsis')

  // macOS 覆盖配置只声明 app；dmg 由脚本在 ad-hoc 签名之后生成
  const macTargets = [].concat(mac.bundle.targets)
  assert.ok(macTargets.includes('app'), 'macOS 覆盖配置必须产出 .app')
  assert.ok(!macTargets.includes('dmg'), 'dmg 不能交给 Tauri 直接打包，否则镜像内是未签名 .app')

  // 覆盖配置不能改身份信息，否则升级会换掉用户数据目录
  assert.equal(mac.identifier, undefined, 'macOS 覆盖配置不应重写 identifier')
  assert.equal(mac.productName, undefined, 'macOS 覆盖配置不应重写 productName')
})

test('macOS 配置关闭 hardened runtime，签名身份留给 CI 注入', () => {
  const mac = json('src-tauri/tauri.macos.conf.json')
  assert.equal(mac.bundle.macOS.hardenedRuntime, false, 'ad-hoc 签名必须关闭 hardened runtime')
  assert.equal(mac.bundle.macOS.signingIdentity, undefined, '不能把签名身份硬编码进仓库')
  assert.match(mac.bundle.macOS.minimumSystemVersion, /^\d+\.\d+$/, '最低系统版本必须是 x.y 形式')
  assert.equal(mac.bundle.category, 'Education')
})

test('dmg 脚本先签名再打包，并生成可校验的 sha256', () => {
  const script = read('scripts/make-macos-dmg.sh')
  const sign = script.indexOf('codesign --force')
  const verify = script.indexOf('codesign --verify')
  const create = script.indexOf('hdiutil create')

  assert.ok(sign > 0, 'dmg 脚本必须对 .app 签名')
  assert.ok(verify > sign, '签名后必须立刻自检')
  assert.ok(create > verify, '必须先签名并验证，再打包 dmg')
  assert.ok(script.includes('hdiutil verify'), '打包后必须校验镜像')
  assert.ok(script.includes('shasum -a 256'), '必须输出 sha256 供用户校验下载完整性')
  // ditto 保留扩展属性与符号链接；cp -R 会破坏 .app 的签名
  assert.ok(script.includes('ditto'), '必须用 ditto 复制 .app')
  const executableLines = script
    .split(/\r?\n/)
    .filter(line => !line.trimStart().startsWith('#'))
    .join('\n')
  assert.ok(!/\bcp -R\b/.test(executableLines), '不能用 cp -R 复制 .app，会破坏签名')
})

test('构建脚本拒绝在非 macOS 上执行，避免产出不可用的包', () => {
  const script = read('scripts/build-macos.mjs')
  assert.ok(script.includes("process.platform !== 'darwin'"), '构建脚本必须拦截非 macOS 平台')
  assert.ok(script.includes('--bundles'), '构建脚本必须显式指定 bundle 类型')
})

test('CI 工作流在 macOS runner 上构建并在打包后验收', () => {
  const workflow = read('.github/workflows/macos-build.yml')
  assert.match(workflow, /runs-on: macos-\d+/, '必须在 macOS runner 上构建')
  assert.match(workflow, /aarch64-apple-darwin,x86_64-apple-darwin/, 'universal 构建需要两个 Rust 目标')
  assert.match(workflow, /npm ci/, '必须用 npm ci 保证依赖可复现')

  const order = [
    'npm run check:macos',
    'npm run tauri:build:mac',
    'npm run bundle:dmg:mac',
    'npm run verify:macos',
    'npm run inspect:macos',
  ]
  let cursor = -1
  for (const step of order) {
    const at = workflow.indexOf(step)
    assert.ok(at > cursor, `工作流步骤顺序错误：${step}`)
    cursor = at
  }
  assert.ok(workflow.includes('upload-artifact'), '必须归档产物，否则用户拿不到 dmg')
  assert.ok(workflow.includes('macos-acceptance-report.md'), '必须归档验收报告')
})

test('Windows 侧检查器被 CI 复用，避免只靠单测自证', () => {
  const workflow = read('.github/workflows/macos-build.yml')
  assert.ok(workflow.includes('npm run inspect:macos'), 'CI 必须用真实产物跑一遍 inspect:macos')
})

test('验收脚本覆盖签名、架构、Gatekeeper 与镜像挂载', () => {
  const script = read('scripts/macos-acceptance.sh')
  for (const needle of [
    'codesign --verify',
    'lipo -archs',
    'hdiutil verify',
    'hdiutil attach',
    'spctl -a -t exec',
    'CFBundleIdentifier',
    'com.exam.assistant',
  ]) {
    assert.ok(script.includes(needle), `验收脚本缺少检查：${needle}`)
  }
  assert.ok(existsSync(new URL('../docs/MACOS_BUILD.md', import.meta.url)), '必须提供 macOS 构建文档')
})

test('macOS 上不提示下载 Windows 安装包', () => {
  const version = read('src/composables/useVersion.ts')
  assert.ok(version.includes('canAutoInstall'), 'useVersion 必须暴露 canAutoInstall 供界面降级')
  assert.ok(version.includes('isMacDesktop'), '必须按平台判断是否支持自动安装')
  assert.ok(version.includes("name.endsWith('.dmg')"), 'macOS 应匹配 dmg 资产')

  const dialog = read('src/components/UpdateDialog.vue')
  assert.ok(dialog.includes('canAutoInstall'), '更新弹窗必须区分平台')
  assert.ok(dialog.includes('.dmg'), 'macOS 上必须引导用户下载 dmg')
})
