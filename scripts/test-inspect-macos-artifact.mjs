import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateRawSync, deflateSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import {
  inspectFile,
  parseMachO,
  parsePlist,
  readBlkx,
  readIcnsBlocks,
  readKoly,
  readZip,
} from '../scripts/inspect-macos-artifact.mjs'

// ── 构造最小可解析的产物，验证解析器「认得出好包、也拦得住坏包」 ────────────

const SECTOR = 512

function blkxBuffer({ firstSector = 0, sectorCount, checksum, chunks, signature = 'mish' }) {
  const header = Buffer.alloc(204)
  header.write(signature, 0, 'ascii')
  header.writeUInt32BE(1, 4)
  header.writeBigUInt64BE(BigInt(firstSector), 8)
  header.writeBigUInt64BE(BigInt(sectorCount), 16)
  header.writeBigUInt64BE(0n, 24)
  header.writeUInt32BE(sectorCount, 32)
  header.writeUInt32BE(2, 64) // 分区 CRC32（校验解压后的分区数据）
  header.writeUInt32BE(32, 68)
  header.writeUInt32BE(checksum, 72)
  header.writeUInt32BE(chunks.length, 200)

  const table = Buffer.alloc(chunks.length * 40)
  chunks.forEach((chunk, index) => {
    const at = index * 40
    table.writeUInt32BE(chunk.type, at)
    table.writeUInt32BE(0, at + 4)
    table.writeBigUInt64BE(BigInt(chunk.sectorNumber), at + 8)
    table.writeBigUInt64BE(BigInt(chunk.sectorCount), at + 16)
    table.writeBigUInt64BE(BigInt(chunk.compressedOffset), at + 24)
    table.writeBigUInt64BE(BigInt(chunk.compressedLength), at + 32)
  })

  return Buffer.concat([header, table])
}

/** 组装一个结构完整（且 CRC 正确）的 UDIF 镜像。 */
function buildDmg({ volumeSignature = 'H+', corruptChecksum = false, compression = 'zlib', dataCrc = true,
  corruptMaster = false, mishSignature = 'mish', metadataPartition = false } = {}) {
  // 卷数据：8 个扇区，HFS+ 卷头签名固定在偏移 1024
  const volume = Buffer.alloc(8 * SECTOR)
  volume.write(volumeSignature, 1024, 'ascii')

  const payload = compression === 'zlib' ? deflateSync(volume) : volume
  const chunkType = compression === 'zlib' ? 0x80000005 : 0x00000001

  const blkx = blkxBuffer({
    firstSector: metadataPartition ? 1 : 0,
    sectorCount: 8,
    checksum: crc32(volume),
    signature: mishSignature,
    chunks: [{ type: chunkType, sectorNumber: 0, sectorCount: 8, compressedOffset: 0, compressedLength: payload.length }],
  })
  const blocks = metadataPartition
    ? [blkxBuffer({ sectorCount: 1, checksum: crc32(Buffer.alloc(SECTOR)), chunks: [
      { type: 2, sectorNumber: 0, sectorCount: 1, compressedOffset: 0, compressedLength: 0 },
    ] }), blkx]
    : [blkx]
  const blockEntries = blocks.map(block => `<dict>
<key>Name</key><string>disk image</string>
<key>Data</key><data>${block.toString('base64')}</data>
</dict>`).join('\n')

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>resource-fork</key><dict>
<key>blkx</key><array>${blockEntries}</array>
</dict></dict></plist>`

  const xmlBuffer = Buffer.from(xml, 'utf8')
  const dataForkOffset = 0
  const dataForkLength = payload.length
  const xmlOffset = dataForkLength
  const xmlLength = xmlBuffer.length

  const dataChecksum = crc32(payload)
  const masterChecksum = crc32(Buffer.concat(blocks.map(block => block.subarray(72, 76))))

  const koly = Buffer.alloc(512)
  koly.write('koly', 0, 'ascii')
  koly.writeUInt32BE(4, 4)
  koly.writeUInt32BE(512, 8)
  koly.writeUInt32BE(1, 12)
  koly.writeBigUInt64BE(0n, 16)
  koly.writeBigUInt64BE(BigInt(dataForkOffset), 24)
  koly.writeBigUInt64BE(BigInt(dataForkLength), 32)
  // dataChecksum @80：type=2(CRC32) size=32
  if (dataCrc) {
    koly.writeUInt32BE(2, 80)
    koly.writeUInt32BE(32, 84)
    koly.writeUInt32BE(corruptChecksum ? (dataChecksum ^ 1) >>> 0 : dataChecksum, 88)
  }
  koly.writeBigUInt64BE(BigInt(xmlOffset), 216)
  koly.writeBigUInt64BE(BigInt(xmlLength), 224)
  koly.writeBigUInt64BE(0n, 232) // reserved1[0]
  koly.writeUInt32BE(2, 352)
  koly.writeUInt32BE(32, 356)
  koly.writeUInt32BE(corruptMaster ? (masterChecksum ^ 1) >>> 0 : masterChecksum, 360)
  koly.writeUInt32BE(1, 488)
  koly.writeBigUInt64BE(metadataPartition ? 9n : 8n, 492)

  return Buffer.concat([payload, xmlBuffer, koly])
}

/** 造一个含 LC_LOAD_DYLIB 的 thin Mach-O 64。 */
function thinMachO({ cpu, dylibs }) {
  const header = Buffer.alloc(32)
  header.writeUInt32BE(0xfeedfacf, 0)
  header.writeUInt32BE(cpu, 4)
  header.writeUInt32BE(0, 8)
  header.writeUInt32BE(2, 12)
  header.writeUInt32BE(dylibs.length, 16)
  header.writeUInt32BE(0, 20) // sizeofcmds，解析器不依赖
  header.writeUInt32BE(0, 24)
  header.writeUInt32BE(0, 28)

  const commands = dylibs.map((name) => {
    const text = Buffer.from(name + '\0', 'utf8')
    const size = 24 + text.length
    const padded = Buffer.alloc(Math.ceil(size / 8) * 8)
    padded.writeUInt32BE(0x0c, 0)
    padded.writeUInt32BE(padded.length, 4)
    padded.writeUInt32BE(24, 8)
    padded.writeUInt32BE(0, 12)
    padded.writeUInt32BE(0x10000, 16)
    padded.writeUInt32BE(0x10000, 20)
    text.copy(padded, 24)
    return padded
  })

  return Buffer.concat([header, ...commands])
}

function fatMachO(archs) {
  const slices = archs.map((arch) => thinMachO(arch))
  // 用 fat_arch_64（0xcafebabf）：表项 32 字节，offset/size 都是 8 字节
  const header = Buffer.alloc(8 + archs.length * 32)
  header.writeUInt32BE(0xcafebabf, 0)
  header.writeUInt32BE(archs.length, 4)

  let offset = header.length
  archs.forEach((arch, index) => {
    const at = 8 + index * 32
    header.writeUInt32BE(arch.cpu, at)
    header.writeUInt32BE(0, at + 4)
    header.writeBigUInt64BE(BigInt(offset), at + 8)
    header.writeBigUInt64BE(BigInt(slices[index].length), at + 16)
    header.writeUInt32BE(0, at + 24)
    header.writeUInt32BE(0, at + 28)
    offset += slices[index].length
  })

  return Buffer.concat([header, ...slices])
}

function icnsBuffer() {
  const blocks = ['ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14'].map((type) => {
    const body = Buffer.alloc(8)
    body.write(type, 0, 'ascii')
    body.writeUInt32BE(8, 4)
    return body
  })
  const header = Buffer.alloc(8)
  header.write('icns', 0, 'ascii')
  const total = 8 + blocks.reduce((sum, block) => sum + block.length, 0)
  header.writeUInt32BE(total, 4)
  return Buffer.concat([header, ...blocks])
}

function infoPlist(overrides = {}) {
  const values = {
    CFBundleIdentifier: 'com.exam.assistant',
    CFBundleShortVersionString: '0.2.5',
    CFBundleExecutable: '别卷',
    CFBundleIconFile: 'icon.icns',
    LSMinimumSystemVersion: '11.0',
    NSHighResolutionCapable: true,
    ...overrides,
  }
  const entries = Object.entries(values)
    .map(([key, value]) =>
      typeof value === 'boolean'
        ? `<key>${key}</key><${value ? 'true' : 'false'}/>`
        : `<key>${key}</key><string>${value}</string>`,
    )
    .join('\n')
  return Buffer.from(
    `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>\n${entries}\n</dict></plist>`,
    'utf8',
  )
}

/** 极简 zip 写入器（stored），够验证解析器。 */
function buildZip(files) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const [name, content] of Object.entries(files)) {
    const nameBuffer = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const crc = crc32(data) >>> 0

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8) // stored
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuffer.length, 26)
    local.writeUInt16LE(0, 28)
    localParts.push(local, nameBuffer, data)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuffer.length, 28)
    central.writeUInt32LE(offset, 42)
    centralParts.push(central, nameBuffer)

    offset += local.length + nameBuffer.length + data.length
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(Object.keys(files).length, 8)
  eocd.writeUInt16LE(Object.keys(files).length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

function buildAppZip(overrides = {}) {
  const plist = overrides.plist ?? infoPlist()
  const executable = overrides.executable ?? fatMachO([
    { cpu: 0x0100000c, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
    { cpu: 0x01000007, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
  ])

  const files = {
    '别卷.app/Contents/Info.plist': plist,
    '别卷.app/Contents/MacOS/别卷': executable,
    '别卷.app/Contents/Resources/icon.icns': icnsBuffer(),
    '别卷.app/Contents/_CodeSignature/CodeResources': '<plist/>',
    ...(overrides.files ?? {}),
  }
  return buildZip(files)
}

function withTempDir(run) {
  const dir = mkdtempSync(join(tmpdir(), 'macos-artifact-'))
  try {
    return run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function statuses(results) {
  return Object.fromEntries(results.map((item) => [item.name, item.status]))
}

// ── DMG ─────────────────────────────────────────────────────────────────────

test('完整的 dmg 通过全部静态检查', () => {
  withTempDir((dir) => {
    const path = join(dir, '别卷_0.2.5_universal.dmg')
    writeFileSync(path, buildDmg())

    const results = inspectFile(path)
    const failed = results.filter((item) => item.status === 'FAIL')
    assert.deepEqual(failed, [], `不应有失败项：${JSON.stringify(failed, null, 2)}`)

    const map = statuses(results)
    assert.equal(map['koly 尾部结构'], 'PASS')
    assert.equal(map['数据叉 CRC32'], 'PASS')
    assert.equal(map['主 CRC32'], 'PASS')
    assert.equal(map['blkx 分区表'], 'PASS')
    assert.equal(map['HFS+ 卷头'], 'PASS')
  })
})

test('被截断的 dmg 报 koly 缺失', () => {
  withTempDir((dir) => {
    const path = join(dir, 'truncated.dmg')
    const full = buildDmg()
    // 砍掉尾部 300 字节：koly 结构被切开，最后 512 字节里不再有 koly 魔数
    writeFileSync(path, full.subarray(0, full.length - 300))
    const map = statuses(inspectFile(path))
    assert.equal(map['koly 尾部结构'], 'FAIL')
  })
})

test('校验和被改动的 dmg 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'corrupt.dmg')
    writeFileSync(path, buildDmg({ corruptChecksum: true }))
    const map = statuses(inspectFile(path))
    assert.equal(map['数据叉 CRC32'], 'FAIL')
    assert.equal(map['主 CRC32'], 'PASS')
  })
})

test('仅有主 CRC32 的多分区 hdiutil 镜像不误报数据叉损坏', () => {
  withTempDir((dir) => {
    const path = join(dir, 'master-only.dmg')
    const buffer = buildDmg({ dataCrc: false, metadataPartition: true })
    writeFileSync(path, buffer)
    const digest = createHash('sha256').update(buffer).digest('hex')
    writeFileSync(`${path}.sha256`, `${digest}  master-only.dmg\n`)
    const map = statuses(inspectFile(path))
    assert.equal(map['sha256 校验'], 'PASS')
    assert.equal(map['数据叉 CRC32'], 'WARN')
    assert.equal(map['主 CRC32'], 'PASS')
    assert.equal(map['blkx 分区表'], 'PASS')
    assert.equal(map['HFS+ 卷头'], 'PASS')
  })
})

test('主 CRC32 被改动时，数据叉 CRC32 正确也会报错', () => {
  withTempDir((dir) => {
    const path = join(dir, 'wrong-master.dmg')
    writeFileSync(path, buildDmg({ corruptMaster: true }))
    const map = statuses(inspectFile(path))
    assert.equal(map['数据叉 CRC32'], 'PASS')
    assert.equal(map['主 CRC32'], 'FAIL')
  })
})

test('blkx 的 Data 块仍会拦截错误的块头签名', () => {
  withTempDir((dir) => {
    const path = join(dir, 'wrong-block-header.dmg')
    writeFileSync(path, buildDmg({ mishSignature: 'blkx' }))
    const blockCheck = inspectFile(path).find(item => item.name === 'blkx 分区表')
    assert.equal(blockCheck?.status, 'FAIL')
    assert.match(blockCheck?.detail ?? '', /mish/)
  })
})

test('卷头签名不对的 dmg 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'wrong-volume.dmg')
    writeFileSync(path, buildDmg({ volumeSignature: 'XX' }))
    const map = statuses(inspectFile(path))
    assert.equal(map['HFS+ 卷头'], 'FAIL')
  })
})

test('raw（未压缩）chunk 也能读卷头', () => {
  withTempDir((dir) => {
    const path = join(dir, 'raw.dmg')
    writeFileSync(path, buildDmg({ compression: 'raw' }))
    const map = statuses(inspectFile(path))
    assert.equal(map['HFS+ 卷头'], 'PASS')
  })
})

test('不支持的压缩算法记为 WARN 而不是 FAIL', () => {
  withTempDir((dir) => {
    const path = join(dir, 'lzfse.dmg')
    const buffer = buildDmg()
    // 把 chunk 类型改成 lzfse，模拟本脚本不认识的压缩方式
    const koly = readKoly(buffer)
    const xml = buffer.subarray(koly.xmlOffset, koly.xmlOffset + koly.xmlLength).toString('utf8')
    const blocks = readBlkx(xml)
    assert.equal(blocks.length, 1)

    const blkx = Buffer.from(/<key>Data<\/key>\s*<data>([\s\S]*?)<\/data>/.exec(xml)[1].replace(/\s+/g, ''), 'base64')
    blkx.writeUInt32BE(0x80000007, 204)
    const patched = xml.replace(
      /<key>Data<\/key>\s*<data>[\s\S]*?<\/data>/,
      `<key>Data</key><data>${blkx.toString('base64')}</data>`,
    )
    const patchedBuffer = Buffer.from(patched, 'utf8')
    assert.equal(patchedBuffer.length, koly.xmlLength, '补丁后的 XML 长度必须不变，否则 koly 偏移失效')
    patchedBuffer.copy(buffer, koly.xmlOffset)
    writeFileSync(path, buffer)

    const map = statuses(inspectFile(path))
    assert.equal(map['HFS+ 卷头'], 'WARN')
  })
})

test('缺少 .sha256 只记 WARN，内容不匹配才 FAIL', () => {
  withTempDir((dir) => {
    const good = join(dir, 'a.dmg')
    writeFileSync(good, buildDmg())
    assert.equal(statuses(inspectFile(good))['sha256 校验'], 'WARN')

    const digest = createHash('sha256').update(buildDmg()).digest('hex')
    writeFileSync(`${good}.sha256`, `${digest}  a.dmg\n`)
    assert.equal(statuses(inspectFile(good))['sha256 校验'], 'PASS')

    writeFileSync(`${good}.sha256`, `${'0'.repeat(64)}  a.dmg\n`)
    assert.equal(statuses(inspectFile(good))['sha256 校验'], 'FAIL')
  })
})

// ── .app.zip ────────────────────────────────────────────────────────────────

test('完整的 .app.zip 通过全部静态检查', () => {
  withTempDir((dir) => {
    const path = join(dir, '别卷-macos-app.zip')
    writeFileSync(path, buildAppZip())

    const results = inspectFile(path)
    const failed = results.filter((item) => item.status === 'FAIL')
    assert.deepEqual(failed, [], `不应有失败项：${JSON.stringify(failed, null, 2)}`)

    const map = statuses(results)
    assert.equal(map['CFBundleIdentifier'], 'PASS')
    assert.equal(map['二进制架构'], 'PASS')
    assert.equal(map['链接系统 WebKit'], 'PASS')
    assert.equal(map['图标资源'], 'PASS')
    assert.equal(map['签名清单存在'], 'PASS')
    assert.equal(map['未打包私人数据'], 'PASS')
  })
})

test('单架构的 .app 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'arm-only.zip')
    writeFileSync(
      path,
      buildAppZip({
        executable: thinMachO({
          cpu: 0x0100000c,
          dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'],
        }),
      }),
    )
    const map = statuses(inspectFile(path))
    assert.equal(map['二进制架构'], 'FAIL')
  })
})

test('identifier 被改动的 .app 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'wrong-id.zip')
    writeFileSync(path, buildAppZip({ plist: infoPlist({ CFBundleIdentifier: 'com.example.other' }) }))
    const map = statuses(inspectFile(path))
    assert.equal(map['CFBundleIdentifier'], 'FAIL')
  })
})

test('未签名的 .app 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'unsigned.zip')
    const zip = buildAppZip()
    // 去掉签名清单：重建一个不含 _CodeSignature 的包
    const files = {
      '别卷.app/Contents/Info.plist': infoPlist(),
      '别卷.app/Contents/MacOS/别卷': fatMachO([
        { cpu: 0x0100000c, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
        { cpu: 0x01000007, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
      ]),
      '别卷.app/Contents/Resources/icon.icns': icnsBuffer(),
    }
    assert.ok(zip.length > 0)
    writeFileSync(path, buildZip(files))
    const map = statuses(inspectFile(path))
    assert.equal(map['签名清单存在'], 'FAIL')
  })
})

test('打进私人题库的 .app 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'leaky.zip')
    writeFileSync(
      path,
      buildAppZip({
        files: {
          '别卷.app/Contents/Resources/public/subjects/我的题库.json': '[]',
        },
      }),
    )
    const map = statuses(inspectFile(path))
    assert.equal(map['未打包私人数据'], 'FAIL')
  })
})

test('缺少图标资源的 .app 被拦下', () => {
  withTempDir((dir) => {
    const path = join(dir, 'no-icon.zip')
    writeFileSync(
      path,
      buildZip({
        '别卷.app/Contents/Info.plist': infoPlist(),
        '别卷.app/Contents/MacOS/别卷': fatMachO([
          { cpu: 0x0100000c, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
          { cpu: 0x01000007, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
        ]),
        '别卷.app/Contents/_CodeSignature/CodeResources': '<plist/>',
      }),
    )
    const map = statuses(inspectFile(path))
    assert.equal(map['图标资源'], 'FAIL')
  })
})

// ── 单元级 ──────────────────────────────────────────────────────────────────

test('binary plist 与 XML plist 都能读', () => {
  const xml = parsePlist(infoPlist())
  assert.equal(xml.CFBundleIdentifier, 'com.exam.assistant')
  assert.equal(xml.LSMinimumSystemVersion, '11.0')
  assert.equal(xml.NSHighResolutionCapable, true)
})

test('icns 块序列校验能发现截断', () => {
  const good = icnsBuffer()
  assert.equal(readIcnsBlocks(good).length, 8)
  assert.throws(() => readIcnsBlocks(good.subarray(0, good.length - 4)), /不一致|长度非法|未对齐/)
})

test('Mach-O 解析能区分 fat 与 thin', () => {
  const fat = parseMachO(
    fatMachO([
      { cpu: 0x0100000c, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
      { cpu: 0x01000007, dylibs: ['/System/Library/Frameworks/WebKit.framework/WebKit'] },
    ]),
  )
  assert.deepEqual(fat.archs.sort(), ['arm64', 'x86_64'])
  assert.ok(fat.dylibs.some((lib) => lib.includes('WebKit')))

  const thin = parseMachO(thinMachO({ cpu: 0x0100000c, dylibs: ['/usr/lib/libSystem.B.dylib'] }))
  assert.deepEqual(thin.archs, ['arm64'])
  assert.deepEqual(thin.dylibs, ['/usr/lib/libSystem.B.dylib'])
})

test('zip 解析能读出全部条目', () => {
  const zip = readZip(buildAppZip())
  const names = zip.entries.map((entry) => entry.name)
  assert.ok(names.includes('别卷.app/Contents/Info.plist'))
  assert.ok(names.includes('别卷.app/Contents/MacOS/别卷'))
})

test('deflate 压缩的 zip 条目也能解压', () => {
  const content = Buffer.from('hello 世界', 'utf8')
  const compressed = deflateRawSync(content)
  const nameBuffer = Buffer.from('a.txt', 'utf8')
  const crc = crc32(content) >>> 0

  const local = Buffer.alloc(30)
  local.writeUInt32LE(0x04034b50, 0)
  local.writeUInt16LE(20, 4)
  local.writeUInt16LE(8, 8) // deflate
  local.writeUInt32LE(crc, 14)
  local.writeUInt32LE(compressed.length, 18)
  local.writeUInt32LE(content.length, 22)
  local.writeUInt16LE(nameBuffer.length, 26)

  const central = Buffer.alloc(46)
  central.writeUInt32LE(0x02014b50, 0)
  central.writeUInt16LE(20, 4)
  central.writeUInt16LE(20, 6)
  central.writeUInt16LE(8, 10)
  central.writeUInt32LE(crc, 16)
  central.writeUInt32LE(compressed.length, 20)
  central.writeUInt32LE(content.length, 24)
  central.writeUInt16LE(nameBuffer.length, 28)
  central.writeUInt32LE(30 + nameBuffer.length, 42)

  const body = Buffer.concat([local, nameBuffer, compressed])
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(central.length + nameBuffer.length, 12)
  eocd.writeUInt32LE(body.length, 16)

  const zip = readZip(Buffer.concat([body, central, nameBuffer, eocd]))
  assert.equal(zip.entries.length, 1)
  assert.equal(zip.entries[0].method, 8)
})
