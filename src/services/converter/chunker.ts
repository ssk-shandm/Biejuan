import type { LlmLogger } from '../llmClient'
import { isRecord, text } from './normalizer'
import { charCount, CONTINUATION_CHARACTERS, numbered, TOP_LEVEL_QUESTION_START } from './sourceLines'
import type { Chunk, ConvertStats, Draft, Section, SectionRole, SourceLine } from './types'

export async function mapWithConcurrency<T, R>(items: T[], limit: number, worker: (item: T, index: number) => Promise<R>) {
  const results = new Array<R>(items.length)
  let next = 0
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await worker(items[index]!, index)
    }
  })
  await Promise.all(runners)
  return results
}

export function findSection(sections: Section[], lineNumber: number): Section | undefined {
  return sections.find((section) => lineNumber >= section.startLine && lineNumber <= section.endLine)
}

export function sanitizeSections(raw: unknown[], first: number, last: number): Section[] {
  const parsed = raw.filter(isRecord).map((item) => {
    const roleText = text(item.role).toLowerCase()
    const role: SectionRole = roleText === 'answers' ? 'answers'
      : roleText === 'ignore' ? 'ignore'
        : roleText === 'materials' ? 'materials'
          : roleText === 'mixed-content' ? 'mixed-content'
            : 'questions'
    return {
      startLine: Math.max(first, Math.floor(Number(item.startLine))),
      endLine: Math.min(last, Math.floor(Number(item.endLine))),
      role,
      title: text(item.title).slice(0, 60),
      hint: text(item.hint).slice(0, 600),
      questionType: text(item.questionType).slice(0, 40) || undefined,
      answerFormat: text(item.answerFormat).slice(0, 40) || undefined,
      materialsRange: text(item.materialsLineRange).slice(0, 40) || undefined,
    }
  }).filter((section) => Number.isFinite(section.startLine) && Number.isFinite(section.endLine) && section.endLine >= section.startLine)
    .sort((a, b) => a.startLine - b.startLine)

  // 去重叠；模型漏掉的行补成题目区，材料区与题目区不强行改判（宁可多转换，不漏题）
  const result: Section[] = []
  let cursor = first
  for (const section of parsed) {
    const start = Math.max(section.startLine, cursor)
    if (start > section.endLine) continue
    if (start > cursor) result.push({ startLine: cursor, endLine: start - 1, role: 'questions', title: '', hint: '' })
    result.push({ ...section, startLine: start })
    cursor = section.endLine + 1
  }
  if (cursor <= last) result.push({ startLine: cursor, endLine: last, role: 'questions', title: '', hint: '' })
  return result
}

export function createChunk(group: SourceLine[], label: string, lineByNumber: Map<number, SourceLine>, sections: Section[]): Chunk {
  const last = group.at(-1)!
  const lastSection = findSection(sections, last.number)
  const continuation: SourceLine[] = []
  let size = 0
  for (let number = last.number + 1; lastSection && number <= lastSection.endLine; number += 1) {
    const line = lineByNumber.get(number)
    if (!line || size + line.text.length > CONTINUATION_CHARACTERS) break
    continuation.push(line)
    size += line.text.length
  }
  const sectionsInChunk = [...new Set(group.map((line) => findSection(sections, line.number)).filter((section): section is Section => Boolean(section)))]
  return { label, lines: group, continuation, sections: sectionsInChunk }
}

const CODE_FENCE = /^\s*```/

function endsInsideCodeFence(group: SourceLine[]): boolean {
  let open = false
  for (const line of group) if (CODE_FENCE.test(line.text)) open = !open
  return open
}

function parseLineRanges(spec: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = []
  for (const part of spec.split(/[,，;；]/)) {
    const trimmed = part.trim()
    if (!trimmed) continue
    const rangeMatch = trimmed.match(/^(\d+)\s*[-—–~～至到]\s*(\d+)$/)
    if (rangeMatch) {
      const a = Number(rangeMatch[1])
      const b = Number(rangeMatch[2])
      ranges.push({ start: Math.min(a, b), end: Math.max(a, b) })
      continue
    }
    const single = trimmed.match(/^(\d+)$/)
    if (single) {
      const value = Number(single[1])
      ranges.push({ start: value, end: value })
    }
  }
  return ranges
}

export function buildChunks(lines: SourceLine[], sections: Section[], limit: number): Chunk[] {
  const lineByNumber = new Map(lines.map((line) => [line.number, line]))
  // 预计算每行进入前的代码围栏状态：代码块内部严禁切分
  const fenceState = new Map<number, boolean>()
  let fenceOpen = false
  for (const line of lines) {
    fenceState.set(line.number, fenceOpen)
    if (CODE_FENCE.test(line.text)) fenceOpen = !fenceOpen
  }
  // 只有 answers / ignore 区段不参与题目转换。
  // materials（阅读材料）与 mixed-content（题文混排）必须保留：
  //   - materials 是题目依赖的原文，模型需要它才能理解题干所指
  //   - mixed-content 本身就是题目所在区段，丢弃会导致整段漏题
  const contentLines = lines.filter((line) => {
    const role = findSection(sections, line.number)?.role
    return role !== 'answers' && role !== 'ignore'
  })
  const sectionSize = new Map(sections.map((section) => [section, charCount(lines.slice(section.startLine - 1, section.endLine))]))
  const groups: SourceLine[][] = []
  let current: SourceLine[] = []
  let size = 0
  let currentSection: Section | undefined
  let currentInFence = false
  const isTopLevelStart = (line: SourceLine) => !fenceState.get(line.number) && TOP_LEVEL_QUESTION_START.test(line.text)
  for (const line of contentLines) {
    const cost = line.text.length + String(line.number).length + 3
    const section = findSection(sections, line.number)
    // 新区段放不进当前分段的剩余空间时，从区段开头另起一段，避免大题（综合题、成套 SQL 题）被切开
    if (section !== currentSection) {
      currentSection = section
      if (current.length && !currentInFence && section && size + (sectionSize.get(section) ?? 0) > limit) {
        groups.push(current)
        current = []
        size = 0
        currentInFence = false
      }
    }
    if (size + cost > limit && current.length && !currentInFence) {
      // 只在顶层大题开头处切分；找不到时等下一个顶层大题，避免拆散复合题小问
      let cut = 0
      for (let index = current.length - 1; index >= 1; index -= 1) {
        if (isTopLevelStart(current[index]!)) {
          cut = index
          break
        }
      }
      if (cut === 0 && isTopLevelStart(line)) cut = current.length
      // 安全上限：长期没有顶层题号时仍要切块，避免单块无限膨胀超过模型上下文
      if (cut === 0 && size > limit * 2) cut = current.length
      if (cut > 0 && cut < current.length) {
        groups.push(current.slice(0, cut))
        current = current.slice(cut)
        size = charCount(current)
        currentInFence = endsInsideCodeFence(current)
      } else if (cut === current.length) {
        groups.push(current)
        current = []
        size = 0
        currentInFence = false
      }
    }
    current.push(line)
    size += cost
    if (CODE_FENCE.test(line.text)) currentInFence = !currentInFence
  }
  if (current.length) groups.push(current)
  return groups.map((group, index) => createChunk(group, `分段 ${index + 1}/${groups.length}`, lineByNumber, sections))
}

/** 解析 chunk 声明的材料范围及前邻 materials 区段，把材料正文连同行号返回给 convert。 */
export function resolveMaterialsText(
  chunk: Chunk,
  lines: SourceLine[],
  sections: Section[],
  maxChars = 6000,
): string {
  const lineByNumber = new Map(lines.map((line) => [line.number, line]))
  const chunkNumbers = new Set(chunk.lines.map((line) => line.number))
  const collected = new Map<number, SourceLine>()
  const addLine = (line: SourceLine | undefined) => {
    if (!line || chunkNumbers.has(line.number) || collected.has(line.number)) return
    collected.set(line.number, line)
  }

  for (const section of chunk.sections) {
    if (!section.materialsRange) continue
    for (const range of parseLineRanges(section.materialsRange)) {
      for (let number = range.start; number <= range.end; number += 1) addLine(lineByNumber.get(number))
    }
  }

  const firstLineNumber = chunk.lines[0]?.number
  if (firstLineNumber !== undefined) {
    const firstSection = findSection(sections, firstLineNumber)
    const sectionIndex = firstSection ? sections.indexOf(firstSection) : -1
    const previous = sectionIndex > 0 ? sections[sectionIndex - 1] : undefined
    if (previous?.role === 'materials') {
      for (const line of lines) {
        if (line.number < previous.startLine) continue
        if (line.number > previous.endLine) break
        addLine(line)
      }
    }
  }

  if (!collected.size) return ''
  const selected: SourceLine[] = []
  let total = 0
  for (const line of [...collected.values()].sort((a, b) => a.number - b.number)) {
    const cost = line.text.length + String(line.number).length + 3
    if (total + cost > maxChars) {
      if (!selected.length) {
        const budget = Math.max(0, maxChars - String(line.number).length - 4)
        selected.push({ number: line.number, text: line.text.slice(0, budget) + '…' })
      }
      break
    }
    selected.push(line)
    total += cost
  }
  return numbered(selected)
}

export function mergeDrafts(all: Draft[], log: LlmLogger) {
  const sorted = [...all].sort((a, b) => a.startLine - b.startLine || b.endLine - a.endLine)
  const signature = (draft: Draft) => text(draft.record.content).replace(/\s+/g, '').slice(0, 80)
  const merged: Draft[] = []
  for (const draft of sorted) {
    const duplicate = [...merged].reverse().find((existing) =>
      existing.startLine === draft.startLine
      || (draft.startLine <= existing.endLine && signature(existing) === signature(draft)))
    if (!duplicate) {
      merged.push(draft)
      continue
    }
    // 同一道题被相邻分段重复识别时，保留信息更完整的一份
    if (JSON.stringify(draft.record).length > JSON.stringify(duplicate.record).length) merged[merged.indexOf(duplicate)] = draft
  }
  const removed = all.length - merged.length
  if (removed > 0) log('info', `按行号合并分段结果，去除重复题目 ${removed} 道`)
  return merged
}

export function attachOrphanImages(
  drafts: Draft[],
  imageLines: Map<string, number>,
  sections: Section[],
  stats: ConvertStats,
  log: LlmLogger,
) {
  const claimed = new Set(drafts.flatMap((draft) => (Array.isArray(draft.record.images) ? draft.record.images.map(String) : [])))
  const unassigned: Array<{ id: string; line: number }> = []
  for (const [id, lineNumber] of imageLines) {
    if (claimed.has(id)) continue
    const owner = drafts.find((draft) => lineNumber >= draft.startLine && lineNumber <= draft.endLine)
    if (!owner) {
      const role = findSection(sections, lineNumber)?.role
      if (role !== 'answers' && role !== 'ignore') unassigned.push({ id, line: lineNumber })
      continue
    }
    const images = Array.isArray(owner.record.images) ? owner.record.images.map(String) : []
    images.push(id)
    owner.record.images = images.sort((a, b) => (imageLines.get(a) ?? 0) - (imageLines.get(b) ?? 0))
    stats.imagesAttached += 1
  }
  if (stats.imagesAttached) log('info', `按图片锚点所在行补挂图片 ${stats.imagesAttached} 张`)
  if (unassigned.length) {
    // 输出具体图片 id 和所在行，便于用户定位是哪张图没挂上
    const detail = unassigned.slice(0, 10).map(item => `${item.id}（第 ${item.line} 行）`).join('、')
    const more = unassigned.length > 10 ? ` 等 ${unassigned.length} 张` : ''
    log('warning', `以下图片不在任何题目的行范围内，未关联到题目：${detail}${more}。可检查该行附近是否为题目区，或手动在题库中补充 images 字段。`)
  }
}
