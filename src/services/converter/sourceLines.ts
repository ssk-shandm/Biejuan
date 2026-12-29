import type { SourceLine } from './types'

const MAX_LINE_CHARACTERS = 1000
export const CONTINUATION_CHARACTERS = 4500
export const QUESTION_START = /^\s*(?:第\s*)?(?:\d{1,4}|[一二三四五六七八九十]{1,3})\s*[.、．:：)）]|^\s*[（(]\s*\d{1,3}\s*[)）]|^\s*(?:Q|例|题|Question)\s*\d/i
/** 更严格的顶层大题起始行：不把复合题内部小问编号（如 (1)、（1）、①）当作大题切分点。 */
export const TOP_LEVEL_QUESTION_START = /^\s*(?:第\s*)?(?:\d{1,4}|[一二三四五六七八九十]{1,3})\s*[.、．:：)）]|^\s*(?:Q|例|题|Question)\s*\d/i
export const IMAGE_ANCHOR = /<source_image id="([^"]+)"\/>/g

export function wrapLongLine(line: string) {
  if (line.length <= MAX_LINE_CHARACTERS) return [line]
  const pieces: string[] = []
  let rest = line
  while (rest.length > MAX_LINE_CHARACTERS) {
    const window = rest.slice(0, MAX_LINE_CHARACTERS)
    const cut = Math.max(window.lastIndexOf('。'), window.lastIndexOf('；'), window.lastIndexOf('. '), window.lastIndexOf(' '))
    const end = cut > MAX_LINE_CHARACTERS / 2 ? cut + 1 : MAX_LINE_CHARACTERS
    pieces.push(rest.slice(0, end))
    rest = rest.slice(end)
  }
  if (rest.trim()) pieces.push(rest)
  return pieces
}

export function toSourceLines(sourceText: string): SourceLine[] {
  const lines: SourceLine[] = []
  for (const raw of sourceText.replace(/^﻿/, '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '')
    if (!line.trim()) continue
    for (const piece of wrapLongLine(line)) lines.push({ number: lines.length + 1, text: piece })
  }
  return lines
}

export function numbered(lines: SourceLine[], maxLineCharacters = Infinity) {
  return lines.map((line) => {
    const body = line.text.length > maxLineCharacters ? `${line.text.slice(0, maxLineCharacters)}…` : line.text
    return `${line.number}| ${body}`
  }).join('\n')
}

export function charCount(lines: SourceLine[]) {
  return lines.reduce((sum, line) => sum + line.text.length + String(line.number).length + 3, 0)
}
