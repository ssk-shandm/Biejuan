#!/usr/bin/env node
/**
 * 在 Windows / Linux 上静态检查 macOS 构建产物（.dmg 与 .app.zip）。
 *
 * 分工：
 *   - 权威验收是 CI 里的 scripts/macos-acceptance.sh（真 Mac，能双击、能过 Gatekeeper）；
 *   - 本脚本补的是「用户实际下载到的那个文件」这一层：不需要 Mac 也能确认
 *     镜像没被截断、校验和正确、签名清单在、架构对、身份信息没写错、没打包私人题库。
 *
 * 判定原则：解析成功且值不对 = FAIL；格式超出本脚本能力 = WARN（绝不因为
 * 解析器不认识某种压缩算法就否掉一个本来正常的产物）。
 *
 * 用法:
 *   node scripts/inspect-macos-artifact.mjs <文件或目录> [...]
 *   npm run inspect:macos -- dist/macos
 *
 * 退出码：有 FAIL 时非 0；只有 WARN 时为 0。
 */

import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { inflateSync, inflateRawSync, crc32 } from 'node:zlib'
import { basename, join, resolve, extname } from 'node:path'
import { pathToFileURL } from 'node:url'

export const PASS = 'PASS'
export const WARN = 'WARN'
export const FAIL = 'FAIL'

const r = (status, name, detail = '') => ({ status, name, detail })
const pass = (name, detail) => r(PASS, name, detail)
const warn = (name, detail) => r(WARN, name, detail)
const bad = (name, detail) => r(FAIL, name, detail)

class Unsupported extends Error {}

const must = (condition, message) => {
  if (!condition) throw new Error(message)
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex')
}

function human(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

const hex32 = (value) => (value >>> 0).toString(16).padStart(8, '0')

// ── DMG（UDIF）──────────────────────────────────────────────────────────────

const BLKX_CHUNK = {
  0x00000000: 'zero',
  0x00000001: 'raw',
  0x00000002: 'ignore',
  0x7ffffffe: 'comment',
  0x80000005: 'zlib',
  0x80000006: 'bzip2',
  0x80000007: 'adc',
  0x80000008: 'lzfse',
  0xffffffff: 'end',
}

/** koly 是镜像最后 512 字节；字段偏移见 UDIF 规范 / libdmg-hfsplus。 */
export function readKoly(buffer) {
  must(buffer.length >= 512, '文件小于 512 字节，不可能是 dmg')
  const base = buffer.length - 512
  const signature = buffer.subarray(base, base + 4).toString('ascii')
  must(signature === 'koly', `尾部没有 koly 魔数（读到 "${signature}"），文件被截断或不是 UDIF 镜像`)

  const u32 = (offset) => buffer.readUInt32BE(base + offset)
  const u64 = (offset) => Number(buffer.readBigUInt64BE(base + offset))

  return {
    version: u32(4),
    headerSize: u32(8),
    dataForkOffset: u64(24),
    dataForkLength: u64(32),
    dataChecksumType: u32(80),
    dataChecksumSize: u32(84),
    dataChecksum: u32(88),
    xmlOffset: u64(216),
    xmlLength: u64(224),
    masterChecksumType: u32(352),
    masterChecksumSize: u32(356),
    masterChecksum: u32(360),
    sectorCount: u64(492),
  }
}

/** 解析 XML plist 里的 blkx 块（每块描述一个分区）。 */
export function readBlkx(xml) {
  const blocks = []
  // 真实镜像里 blkx 是 <key>blkx</key><array><dict>…</dict></array>，
  // 但也有直接跟 <dict> 的变体，两种都接受
  const blockRe = /<key>blkx<\/key>\s*(?:<array>\s*)?<dict>([\s\S]*?)<\/dict>/g
  let blockMatch
  while ((blockMatch = blockRe.exec(xml)) !== null) {
    const body = blockMatch[1]
    const nameMatch = /<key>Name<\/key>\s*<string>([^<]*)<\/string>/.exec(body)
    const dataMatch = /<key>Data<\/key>\s*<data>([\s\S]*?)<\/data>/.exec(body)
    if (!dataMatch) continue

    const raw = Buffer.from(dataMatch[1].replace(/\s+/g, ''), 'base64')
    must(raw.subarray(0, 4).toString('ascii') === 'mish', 'blkx 块魔数错误')

    const sectorCount = Number(raw.readBigUInt64BE(16))
    const checksumType = raw.readUInt32BE(68)
    const checksumSize = raw.readUInt32BE(72)
    const checksum = raw.readUInt32BE(76)
    const chunkCount = raw.readUInt32BE(200)
    must(204 + chunkCount * 40 <= raw.length, 'blkx chunk 表越界，镜像已损坏')

    const runs = []
    for (let index = 0; index < chunkCount; index += 1) {
      const at = 204 + index * 40
      runs.push({
        type: raw.readUInt32BE(at),
        sectorNumber: Number(raw.readBigUInt64BE(at + 8)),
        sectorCount: Number(raw.readBigUInt64BE(at + 16)),
        compressedOffset: Number(raw.readBigUInt64BE(at + 24)),
        compressedLength: Number(raw.readBigUInt64BE(at + 32)),
      })
    }
    blocks.push({ name: nameMatch ? nameMatch[1] : '', sectorCount, checksumType, checksumSize, checksum, runs })
  }
  must(blocks.length > 0, 'XML plist 中没有任何 blkx 块，镜像结构不完整')
  return blocks
}

/** 解出某个 blkx 块开头至少 `need` 字节；遇到不支持的压缩算法返回 null。 */
function readBlockHead(buffer, dataForkOffset, block, need) {
  let collected = Buffer.alloc(0)
  for (const run of block.runs) {
    if (collected.length >= need) break
    if (run.type === 0x7ffffffe || run.type === 0xffffffff) continue

    const from = dataForkOffset + run.compressedOffset
    const to = from + run.compressedLength
    must(to <= buffer.length, 'chunk 偏移超出文件范围，镜像已损坏')
    const slice = buffer.subarray(from, to)

    if (run.type === 0x00000001) {
      collected = Buffer.concat([collected, slice])
    } else if (run.type === 0x00000005 || run.type === 0x80000005) {
      try {
        collected = Buffer.concat([collected, inflateSync(slice)])
      } catch (error) {
        throw new Error(`zlib 解压失败，镜像已损坏：${error.message}`)
      }
    } else if (run.type === 0x00000000) {
      collected = Buffer.concat([collected, Buffer.alloc(run.sectorCount * 512)])
    } else {
      return null // bzip2 / lzfse / adc 需要额外依赖
    }
  }
  return collected.length >= need ? collected.subarray(0, need) : null
}

export function inspectDmg(path) {
  const results = []
  const buffer = readFileSync(path)
  results.push(pass('dmg 体积', human(buffer.length)))

  let koly
  try {
    koly = readKoly(buffer)
    results.push(pass('koly 尾部结构', `version=${koly.version}，声明 ${koly.sectorCount} 个扇区`))
  } catch (error) {
    results.push(bad('koly 尾部结构', error.message))
    return results
  }

  const dataEnd = koly.dataForkOffset + koly.dataForkLength
  if (dataEnd > buffer.length) {
    results.push(bad('数据叉边界', `数据叉结束于 ${dataEnd}，文件只有 ${buffer.length} 字节`))
    return results
  }
  results.push(pass('数据叉边界', `偏移 ${koly.dataForkOffset}，长度 ${human(koly.dataForkLength)}`))

  // XML plist 与分区表
  let blocks = []
  try {
    must(koly.xmlOffset + koly.xmlLength <= buffer.length, 'XML 区段超出文件范围')
    const xml = buffer.subarray(koly.xmlOffset, koly.xmlOffset + koly.xmlLength).toString('utf8')
    must(xml.includes('<plist'), 'XML 区段不是 plist')
    blocks = readBlkx(xml)
    const total = blocks.reduce((sum, block) => sum + block.sectorCount, 0)
    must(
      total === koly.sectorCount,
      `blkx 扇区合计 ${total} 与 koly 声明 ${koly.sectorCount} 不一致`,
    )
    results.push(
      pass(
        'blkx 分区表',
        `${blocks.length} 个分区，${blocks.reduce((sum, block) => sum + block.runs.length, 0)} 个 chunk，扇区数一致`,
      ),
    )
  } catch (error) {
    results.push(bad('blkx 分区表', error.message))
    return results
  }

  // 数据叉 CRC 覆盖压缩数据；主 CRC 则覆盖各 blkx 表中的 CRC 值。
  const checksumFailures = []
  const checksumPasses = []
  const dataForkCrc = crc32(buffer.subarray(koly.dataForkOffset, dataEnd)) >>> 0
  if (koly.dataChecksumType === 2 && koly.dataChecksumSize === 32) {
    if (koly.dataChecksum === dataForkCrc) {
      checksumPasses.push(`数据叉 ${hex32(dataForkCrc)}`)
    } else {
      checksumFailures.push(`数据叉实际 ${hex32(dataForkCrc)}，记录 ${hex32(koly.dataChecksum)}`)
    }
  }

  if (koly.masterChecksumType === 2 && koly.masterChecksumSize === 32) {
    const blockChecksums = blocks.filter((block) => block.checksumType === 2 && block.checksumSize === 32)
    if (blockChecksums.length > 0) {
      const checksumBytes = Buffer.alloc(blockChecksums.length * 4)
      blockChecksums.forEach((block, index) => checksumBytes.writeUInt32BE(block.checksum, index * 4))
      const masterCrc = crc32(checksumBytes) >>> 0
      if (masterCrc === koly.masterChecksum) {
        checksumPasses.push(`主校验和 ${hex32(masterCrc)}`)
      } else {
        checksumFailures.push(`主校验和实际 ${hex32(masterCrc)}，记录 ${hex32(koly.masterChecksum)}`)
      }
    }
  }

  if (checksumFailures.length > 0) {
    results.push(bad('校验和（CRC32）', `${checksumFailures.join(' / ')}；文件已损坏或被改动`))
  } else if (checksumPasses.length > 0) {
    results.push(pass('校验和（CRC32）', checksumPasses.join('；')))
  } else {
    results.push(warn('校验和', '镜像未写入可识别的 CRC32 校验和，无法在本机校验完整性（Mac 上 hdiutil verify 仍会检查）'))
  }

  // 卷头：HFS+ 卷头在卷内偏移 1024；逐个分区找
  let volumeFound = null
  let unsupported = null
  for (const block of blocks) {
    let head
    try {
      head = readBlockHead(buffer, koly.dataForkOffset, block, 1536)
    } catch (error) {
      results.push(bad('HFS+ 卷头', error.message))
      return results
    }
    if (head === null) {
      unsupported = block.runs.map((run) => BLKX_CHUNK[run.type] ?? run.type).find((name) => name !== 'raw' && name !== 'zlib' && name !== 'zero')
      continue
    }
    const signature = head.subarray(1024, 1026).toString('ascii')
    if (signature === 'H+' || signature === 'HX') {
      volumeFound = { name: block.name, signature }
      break
    }
  }

  if (volumeFound) {
    results.push(pass('HFS+ 卷头', `${volumeFound.signature}${volumeFound.name ? `（卷名 ${volumeFound.name}）` : ''}`))
  } else if (unsupported) {
    results.push(warn('HFS+ 卷头', `分区使用 ${unsupported} 压缩，本脚本不解析；以 Mac 上 hdiutil verify 为准`))
  } else {
    results.push(bad('HFS+ 卷头', '所有分区的偏移 1024 处都不是 H+ / HX 签名，镜像内可能不是 HFS+ 卷'))
  }

  return results
}

// ── ZIP（只处理 stored / deflate，够读 ditto 产物）──────────────────────────

export function readZip(buffer) {
  let eocd = -1
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65558); offset -= 1) {
    if (buffer.readUInt32LE(offset) === 0x06054b50) {
      eocd = offset
      break
    }
  }
  must(eocd !== -1, '找不到 zip 目录结尾（EOCD），文件不是 zip 或已损坏')

  const count = buffer.readUInt16LE(eocd + 10)
  const cdOffset = buffer.readUInt32LE(eocd + 16)
  if (count === 0xffff || cdOffset === 0xffffffff) throw new Unsupported('zip64 格式，本脚本未实现')

  const entries = []
  let cursor = cdOffset
  for (let index = 0; index < count; index += 1) {
    must(cursor + 46 <= buffer.length, `第 ${index + 1} 个中央目录项越界`)
    must(buffer.readUInt32LE(cursor) === 0x02014b50, `第 ${index + 1} 个中央目录项签名错误`)
    const method = buffer.readUInt16LE(cursor + 10)
    const compressedSize = buffer.readUInt32LE(cursor + 20)
    const size = buffer.readUInt32LE(cursor + 24)
    const nameLength = buffer.readUInt16LE(cursor + 28)
    const extraLength = buffer.readUInt16LE(cursor + 30)
    const commentLength = buffer.readUInt16LE(cursor + 32)
    const localOffset = buffer.readUInt32LE(cursor + 42)
    const name = buffer.subarray(cursor + 46, cursor + 46 + nameLength).toString('utf8')

    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    entries.push({
      name,
      method,
      compressedSize,
      size,
      dataStart: localOffset + 30 + localNameLength + localExtraLength,
    })
    cursor += 46 + nameLength + extraLength + commentLength
  }
  return { entries, buffer }
}

export function readZipEntry(zip, entry) {
  const slice = zip.buffer.subarray(entry.dataStart, entry.dataStart + entry.compressedSize)
  must(slice.length === entry.compressedSize, `${entry.name} 数据被截断`)
  if (entry.method === 0) return slice
  if (entry.method === 8) {
    try {
      return inflateRawSync(slice)
    } catch (error) {
      throw new Error(`${entry.name} 解压失败：${error.message}`)
    }
  }
  throw new Unsupported(`${entry.name} 使用压缩方式 ${entry.method}，本脚本只支持 stored / deflate`)
}

// ── plist（XML 与 binary）───────────────────────────────────────────────────

export function parsePlist(buffer) {
  if (buffer.subarray(0, 6).toString('ascii') === 'bplist') return parseBinaryPlist(buffer)
  const text = buffer.toString('utf8')
  must(text.includes('<plist'), '既不是 binary plist 也不是 XML plist')
  return parseXmlPlist(text)
}

function decodeXml(value) {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
}

/** 只取顶层 dict 的标量键，够读 Info.plist 的关键字段。 */
function parseXmlPlist(text) {
  const dict = {}
  const pairRe =
    /<key>([^<]+)<\/key>\s*(<string>([\s\S]*?)<\/string>|<integer>([^<]*)<\/integer>|<true\s*\/>|<false\s*\/>)/g
  let match
  while ((match = pairRe.exec(text)) !== null) {
    const [, key, raw, str, int] = match
    if (str !== undefined) dict[key] = decodeXml(str)
    else if (int !== undefined) dict[key] = Number(int)
    else if (/^<true/.test(raw)) dict[key] = true
    else dict[key] = false
  }
  return dict
}

function readSized(buffer, offset, size) {
  let value = 0
  for (let index = 0; index < size; index += 1) value = value * 256 + buffer[offset + index]
  return value
}

export function parseBinaryPlist(buffer) {
  must(buffer.subarray(0, 8).toString('ascii') === 'bplist00', 'binary plist 魔数错误')
  const trailer = buffer.length - 32
  const offsetIntSize = buffer[trailer + 6]
  const objectRefSize = buffer[trailer + 7]
  const numObjects = Number(buffer.readBigUInt64BE(trailer + 8))
  const topObject = Number(buffer.readBigUInt64BE(trailer + 16))
  const offsetTableOffset = Number(buffer.readBigUInt64BE(trailer + 24))

  const offsets = []
  for (let index = 0; index < numObjects; index += 1) {
    offsets.push(readSized(buffer, offsetTableOffset + index * offsetIntSize, offsetIntSize))
  }

  const cache = new Map()
  const parseObject = (reference) => {
    if (cache.has(reference)) return cache.get(reference)
    must(reference < offsets.length, `plist 对象引用 ${reference} 越界`)
    const at = offsets[reference]
    const marker = buffer[at]
    const type = marker >> 4
    let size = marker & 0x0f
    let cursor = at + 1

    if (size === 0x0f) {
      const intMarker = buffer[cursor]
      const intSize = 1 << (intMarker & 0x0f)
      size = readSized(buffer, cursor + 1, intSize)
      cursor += 1 + intSize
    }

    let value
    switch (type) {
      case 0x0:
        value = marker === 0x09 ? true : marker === 0x08 ? false : null
        break
      case 0x1:
        value = readSized(buffer, cursor, 1 << size)
        break
      case 0x4:
        value = buffer.subarray(cursor, cursor + size)
        break
      case 0x5:
        value = buffer.subarray(cursor, cursor + size).toString('ascii')
        break
      case 0x6:
        value = Buffer.from(buffer.subarray(cursor, cursor + size * 2)).swap16().toString('utf16le')
        break
      case 0xa:
        value = Array.from({ length: size }, (_, index) =>
          parseObject(readSized(buffer, cursor + index * objectRefSize, objectRefSize)),
        )
        break
      case 0xd: {
        value = {}
        for (let index = 0; index < size; index += 1) {
          const keyRef = readSized(buffer, cursor + index * objectRefSize, objectRefSize)
          const valueRef = readSized(buffer, cursor + size * objectRefSize + index * objectRefSize, objectRefSize)
          value[parseObject(keyRef)] = parseObject(valueRef)
        }
        break
      }
      default:
        throw new Unsupported(`plist 对象类型 0x${type.toString(16)} 未实现`)
    }
    cache.set(reference, value)
    return value
  }

  return parseObject(topObject)
}

// ── Mach-O ──────────────────────────────────────────────────────────────────

const CPU_NAMES = {
  7: 'i386',
  0x01000007: 'x86_64',
  12: 'arm',
  0x0100000c: 'arm64',
  0x0200000c: 'arm64_32',
}

const DYLIB_COMMANDS = new Set([0x0c, 0x80000018, 0x8000001f])

export function parseMachO(buffer) {
  must(buffer.length >= 8, '文件太小，不是 Mach-O')
  const magic = buffer.readUInt32BE(0)

  if (magic === 0xcafebabe || magic === 0xcafebabf) {
    const is64 = magic === 0xcafebabf
    const count = buffer.readUInt32BE(4)
    const entrySize = is64 ? 32 : 20
    const archs = []
    const dylibs = new Set()
    for (let index = 0; index < count; index += 1) {
      const at = 8 + index * entrySize
      must(at + entrySize <= buffer.length, 'fat 头被截断')
      const cpu = buffer.readUInt32BE(at)
      const offset = is64 ? Number(buffer.readBigUInt64BE(at + 8)) : buffer.readUInt32BE(at + 8)
      archs.push(CPU_NAMES[cpu] ?? `cpu:0x${cpu.toString(16)}`)
      must(offset < buffer.length, `fat 成员偏移 ${offset} 越界`)
      for (const lib of readDylibs(buffer, offset)) dylibs.add(lib)
    }
    return { archs, dylibs: [...dylibs] }
  }

  must(
    magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe,
    `未知的 Mach-O 魔数 0x${magic.toString(16)}`,
  )
  const little = magic === 0xcefaedfe || magic === 0xcffaedfe
  const cpu = little ? buffer.readUInt32LE(4) : buffer.readUInt32BE(4)
  return { archs: [CPU_NAMES[cpu] ?? `cpu:0x${cpu.toString(16)}`], dylibs: readDylibs(buffer, 0) }
}

function readDylibs(buffer, sliceStart) {
  const magic = buffer.readUInt32BE(sliceStart)
  const is64 = magic === 0xfeedfacf || magic === 0xcffaedfe
  const little = magic === 0xcefaedfe || magic === 0xcffaedfe
  const read = (offset) => (little ? buffer.readUInt32LE(offset) : buffer.readUInt32BE(offset))

  const ncmds = read(sliceStart + 16)
  let cursor = sliceStart + (is64 ? 32 : 28)
  const dylibs = []

  for (let index = 0; index < ncmds; index += 1) {
    if (cursor + 8 > buffer.length) break
    const cmd = read(cursor)
    const cmdsize = read(cursor + 4)
    if (cmdsize < 8) break
    if (DYLIB_COMMANDS.has(cmd)) {
      const start = cursor + read(cursor + 8)
      const end = buffer.indexOf(0, start)
      if (end > start) dylibs.push(buffer.subarray(start, end).toString('utf8'))
    }
    cursor += cmdsize
  }
  return dylibs
}

// ── .icns ───────────────────────────────────────────────────────────────────

export const ICNS_REQUIRED = ['ic07', 'ic08', 'ic09', 'ic10', 'ic11', 'ic12', 'ic13', 'ic14']

export function readIcnsBlocks(buffer) {
  must(buffer.subarray(0, 4).toString('ascii') === 'icns', '魔数不是 icns')
  const declared = buffer.readUInt32BE(4)
  must(declared === buffer.length, `头部长度 ${declared} 与文件大小 ${buffer.length} 不一致`)
  const types = []
  let offset = 8
  while (offset + 8 <= buffer.length) {
    const type = buffer.subarray(offset, offset + 4).toString('ascii')
    const length = buffer.readUInt32BE(offset + 4)
    must(length >= 8 && offset + length <= buffer.length, `${type} 块长度非法`)
    types.push(type)
    offset += length
  }
  must(offset === buffer.length, '块序列未对齐到文件末尾')
  return types
}

// ── .app.zip ────────────────────────────────────────────────────────────────

const EXPECTED = {
  identifier: 'com.exam.assistant',
  minimumSystemVersion: '11.0',
}

export function inspectAppZip(path) {
  const results = []
  const buffer = readFileSync(path)
  results.push(pass('zip 体积', human(buffer.length)))

  let zip
  try {
    zip = readZip(buffer)
    results.push(pass('zip 目录结构', `${zip.entries.length} 个条目`))
  } catch (error) {
    results.push(error instanceof Unsupported ? warn('zip 目录结构', error.message) : bad('zip 目录结构', error.message))
    return results
  }

  const names = zip.entries.map((entry) => entry.name)
  const plistPath = names.find((name) => /^[^/]+\.app\/Contents\/Info\.plist$/.test(name))
  if (!plistPath) {
    results.push(bad('.app 顶层目录', '找不到 <名称>.app/Contents/Info.plist'))
    return results
  }
  const bundleRoot = plistPath.slice(0, plistPath.indexOf('Contents/'))
  results.push(pass('.app 顶层目录', bundleRoot.replace(/\/$/, '')))

  let plist = null
  try {
    const entry = zip.entries.find((item) => item.name === plistPath)
    plist = parsePlist(readZipEntry(zip, entry))
    results.push(pass('Info.plist 可解析', '结构合法'))
  } catch (error) {
    results.push(error instanceof Unsupported ? warn('Info.plist 可解析', error.message) : bad('Info.plist 可解析', error.message))
  }

  if (plist) {
    results.push(
      plist.CFBundleIdentifier === EXPECTED.identifier
        ? pass('CFBundleIdentifier', plist.CFBundleIdentifier)
        : bad('CFBundleIdentifier', `期望 ${EXPECTED.identifier}，实际 ${plist.CFBundleIdentifier ?? '<缺失>'}`),
    )
    results.push(
      plist.CFBundleShortVersionString
        ? pass('CFBundleShortVersionString', plist.CFBundleShortVersionString)
        : bad('CFBundleShortVersionString', '缺少版本号'),
    )
    results.push(
      plist.LSMinimumSystemVersion === EXPECTED.minimumSystemVersion
        ? pass('LSMinimumSystemVersion', plist.LSMinimumSystemVersion)
        : bad('LSMinimumSystemVersion', `期望 ${EXPECTED.minimumSystemVersion}，实际 ${plist.LSMinimumSystemVersion ?? '<缺失>'}`),
    )
    results.push(
      plist.CFBundleIconFile
        ? pass('CFBundleIconFile', plist.CFBundleIconFile)
        : bad('CFBundleIconFile', '未声明图标，Finder 会显示默认图标'),
    )

    const executable = plist.CFBundleExecutable
    if (!executable) {
      results.push(bad('CFBundleExecutable', '缺少可执行文件名'))
    } else {
      const execPath = `${bundleRoot}Contents/MacOS/${executable}`
      const entry = zip.entries.find((item) => item.name === execPath)
      if (!entry) {
        results.push(bad('主程序存在', `zip 中没有 ${execPath}`))
      } else {
        results.push(pass('主程序存在', `${execPath}（${human(entry.size)}）`))
        try {
          const mach = parseMachO(readZipEntry(zip, entry))
          const universal = mach.archs.includes('arm64') && mach.archs.includes('x86_64')
          results.push(
            universal
              ? pass('二进制架构', mach.archs.join(' + '))
              : bad('二进制架构', `期望 arm64 + x86_64，实际 ${mach.archs.join(' + ')}`),
          )
          results.push(
            mach.dylibs.some((lib) => lib.includes('WebKit.framework'))
              ? pass('链接系统 WebKit', '使用系统 WebView，未捆绑 Chromium')
              : bad('链接系统 WebKit', `未链接 WebKit：${mach.dylibs.slice(0, 3).join(', ') || '<无 dylib>'}`),
          )
        } catch (error) {
          results.push(error instanceof Unsupported ? warn('二进制架构', error.message) : bad('二进制架构', error.message))
        }
      }
    }
  }

  const icns = zip.entries.find(
    (entry) => entry.name.startsWith(`${bundleRoot}Contents/Resources/`) && entry.name.endsWith('.icns'),
  )
  if (!icns) {
    results.push(bad('图标资源', 'Contents/Resources 下没有 .icns'))
  } else {
    try {
      const types = readIcnsBlocks(readZipEntry(zip, icns))
      const missing = ICNS_REQUIRED.filter((type) => !types.includes(type))
      results.push(
        missing.length === 0
          ? pass('图标资源', `${basename(icns.name)}，${types.length} 个块`)
          : bad('图标资源', `缺少块：${missing.join(', ')}`),
      )
    } catch (error) {
      results.push(bad('图标资源', error.message))
    }
  }

  const codeResources = names.includes(`${bundleRoot}Contents/_CodeSignature/CodeResources`)
  results.push(
    codeResources
      ? pass('签名清单存在', '_CodeSignature/CodeResources（真正的验签仍需 Mac）')
      : bad('签名清单存在', '缺少 _CodeSignature/CodeResources，.app 未签名'),
  )

  const leaked = names.filter(
    (name) =>
      /(^|\/)public\/subjects\/[^/]+\.json$/.test(name) ||
      /(^|\/)public\/images\/[^/]+\.(png|jpe?g|gif|webp)$/i.test(name) ||
      /(^|\/)wrong-notebooks\/[^/]+\.json$/.test(name),
  )
  results.push(
    leaked.length === 0
      ? pass('未打包私人数据', '无题库 / 题目图片 / 错题本')
      : bad('未打包私人数据', `发现 ${leaked.length} 个私人文件：${leaked.slice(0, 3).join(', ')}`),
  )

  const junk = names.filter((name) => name.includes('.DS_Store'))
  results.push(
    junk.length === 0 ? pass('无 .DS_Store 污染', '干净') : bad('无 .DS_Store 污染', `含 ${junk.length} 个 .DS_Store`),
  )

  return results
}

// ── 入口 ────────────────────────────────────────────────────────────────────

function verifyChecksum(file) {
  const sidecar = `${file}.sha256`
  if (!existsSync(sidecar)) return warn('sha256 校验', '未提供同名 .sha256 文件，无法比对完整性')
  const expected = readFileSync(sidecar, 'utf8').trim().split(/\s+/)[0].toLowerCase()
  const actual = sha256(readFileSync(file))
  return actual === expected
    ? pass('sha256 校验', `${actual.slice(0, 16)}… 与 .sha256 一致`)
    : bad('sha256 校验', `期望 ${expected.slice(0, 16)}…，实际 ${actual.slice(0, 16)}…`)
}

function collectTargets(inputs) {
  const targets = []
  for (const input of inputs) {
    const path = resolve(input)
    must(existsSync(path), `路径不存在：${path}`)
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) {
        if (/\.(dmg|zip)$/i.test(name)) targets.push(join(path, name))
      }
    } else {
      targets.push(path)
    }
  }
  return targets
}

export function inspectFile(file) {
  const results = [verifyChecksum(file)]
  try {
    results.push(...(extname(file).toLowerCase() === '.dmg' ? inspectDmg(file) : inspectAppZip(file)))
  } catch (error) {
    results.push(bad('整体检查', error.message))
  }
  return results
}

async function main() {
  const inputs = process.argv.slice(2)
  if (inputs.length === 0) {
    console.error('用法: node scripts/inspect-macos-artifact.mjs <dmg|zip|目录> [...]')
    process.exit(2)
  }

  const files = collectTargets(inputs)
  if (files.length === 0) {
    console.error('[inspect:macos] 指定目录里没有 .dmg 或 .zip')
    process.exit(2)
  }

  let failed = 0
  let warned = 0
  let total = 0
  for (const file of files) {
    console.log(`\n== ${basename(file)} ==`)
    for (const item of inspectFile(file)) {
      total += 1
      if (item.status === FAIL) failed += 1
      if (item.status === WARN) warned += 1
      console.log(`[${item.status}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`)
    }
  }

  console.log('')
  if (failed > 0) {
    console.error(`[inspect:macos] 失败 ${failed} 项 / 共 ${total} 项。这个产物不要发给用户。`)
    process.exit(1)
  }
  console.log(`[inspect:macos] OK - ${total} 项通过（${warned} 项需在 Mac 上复核）。`)
  console.log('[inspect:macos] 启动、Gatekeeper、拖拽安装只能在 Mac 上验；以 CI 的 macos-acceptance-report.md 为准。')
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  await main()
}
