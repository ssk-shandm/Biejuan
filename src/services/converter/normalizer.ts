import type { ContentFormat } from '../../types'
import { inheritedContentFormat, normalizeContentFormat } from '../../utils/contentFormat'
import type { Draft, QuestionRecord } from './types'

const QUESTION_TYPES = ['single', 'multiple', 'true-false', 'fill', 'short-answer', 'program-analysis', 'code', 'compound'] as const
const SUB_QUESTION_TYPES = ['single', 'multiple', 'fill', 'short-answer', 'program-analysis', 'code'] as const
const TYPE_ALIASES: Record<string, string> = {
  单选: 'single', 单选题: 'single', 'single-choice': 'single', choice: 'single',
  多选: 'multiple', 多选题: 'multiple', 'multiple-choice': 'multiple', 'multi-choice': 'multiple',
  判断: 'true-false', 判断题: 'true-false', truefalse: 'true-false', true_false: 'true-false', judge: 'true-false', boolean: 'true-false',
  填空: 'fill', 填空题: 'fill', blank: 'fill', 'fill-in': 'fill', 'fill-blank': 'fill',
  简答: 'short-answer', 简答题: 'short-answer', 问答题: 'short-answer', 论述题: 'short-answer', shortanswer: 'short-answer', short_answer: 'short-answer', essay: 'short-answer',
  程序分析: 'program-analysis', 程序分析题: 'program-analysis', program_analysis: 'program-analysis', 读程序: 'program-analysis',
  编程: 'code', 编程题: 'code', 代码题: 'code', programming: 'code',
  综合: 'compound', 综合题: 'compound', 综合应用题: 'compound', 材料题: 'compound', 案例题: 'compound',
}

export const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value))
export const text = (value: unknown) => (value == null ? '' : String(value)).trim()
export const hasMarkdown = (...values: unknown[]) => values.some((value) => typeof value === 'string' && (value.includes('```') || /^\s*\|.+\|\s*$/m.test(value)))

export function resolveFieldFormat(value: unknown, content: unknown, fallback: ContentFormat): ContentFormat {
  const format = normalizeContentFormat(value, hasMarkdown(content) ? 'markdown' : fallback)
  return format === 'text' ? 'markdown' : format
}

export function markdownContent(value: string, format: ContentFormat): string {
  return value && (format === 'mermaid' || format === 'plantuml')
    ? '\n\n```' + format + '\n' + value + '\n```\n' : value
}

// ── JSON 解析 ──

export function stripCodeFence(content: string) {
  const trimmed = content.trim()
  return trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)?.[1]?.trim() ?? trimmed
}

/** 把字符串字面量里未转义的控制字符（制表符、换行等）转义，模型抄写原文代码时常见 */
export function escapeControlCharactersInStrings(json: string) {
  let result = ''
  let inString = false
  let escaped = false
  for (const character of json) {
    if (inString) {
      if (escaped) escaped = false
      else if (character === '\\') escaped = true
      else if (character === '"') inString = false
      else if (character < ' ') {
        result += character === '\n' ? '\\n' : character === '\r' ? '\\r' : character === '\t' ? '\\t' : `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`
        continue
      }
    } else if (character === '"') inString = true
    result += character
  }
  return result
}

export function parseJsonLoose(content: string): unknown {
  const cleaned = escapeControlCharactersInStrings(stripCodeFence(content))
  try {
    return JSON.parse(cleaned)
  } catch (error) {
    const objectStart = cleaned.indexOf('{')
    const arrayStart = cleaned.indexOf('[')
    const start = objectStart < 0 ? arrayStart : arrayStart < 0 ? objectStart : Math.min(objectStart, arrayStart)
    const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'))
    if (start >= 0 && end > start) {
      try { return JSON.parse(cleaned.slice(start, end + 1)) } catch { /* 抛出原始错误 */ }
    }
    throw new Error(`模型输出不是合法 JSON：${error instanceof Error ? error.message : String(error)}`)
  }
}

export function pickArray(value: unknown, keys: string[]): unknown[] {
  if (Array.isArray(value)) return value
  if (!isRecord(value)) throw new Error('模型输出的 JSON 根节点既不是对象也不是数组')
  for (const key of keys) if (Array.isArray(value[key])) return value[key] as unknown[]
  const firstArray = Object.values(value).find(Array.isArray)
  if (firstArray) return firstArray as unknown[]
  if ('content' in value || 'type' in value) return [value]
  throw new Error(`模型输出中缺少 ${keys[0]} 数组`)
}

// ── 模型输出归一化 ──

export function normalizeType(value: unknown) {
  const key = text(value).toLowerCase()
  if ((QUESTION_TYPES as readonly string[]).includes(key)) return key
  return TYPE_ALIASES[key] ?? TYPE_ALIASES[text(value)] ?? 'short-answer'
}

export function normalizeOptions(value: unknown): Record<string, string> {
  const entries: Array<[string, string]> = []
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      const raw = isRecord(item) ? text(item.text ?? item.content ?? item.value) : text(item)
      const key = isRecord(item) && /^[A-Z]$/i.test(text(item.key ?? item.label)) ? text(item.key ?? item.label).toUpperCase() : String.fromCharCode(65 + index)
      entries.push([key, raw])
    })
  } else if (isRecord(value)) {
    for (const [key, raw] of Object.entries(value)) {
      const normalizedKey = key.trim().replace(/[.、．:：)）]$/, '').toUpperCase()
      if (/^[A-Z]$/.test(normalizedKey)) entries.push([normalizedKey, text(raw)])
    }
  }
  return Object.fromEntries(entries
    .map(([key, raw]) => [key, raw.replace(/^[A-Z]\s*[.、．:：)）]\s*/, '').trim()] as [string, string])
    .filter(([, raw]) => raw))
}

export function choiceLetters(value: unknown, options: Record<string, string>) {
  const keys = new Set(Object.keys(options))
  const candidates = Array.isArray(value) ? value.map(text) : [text(value)]
  const letters: string[] = []
  for (const candidate of candidates) {
    const upper = candidate.toUpperCase().replace(/[\s,，、;；/|和及]+/g, '')
    if (/^[A-Z]+$/.test(upper)) letters.push(...upper.split(''))
    else {
      // 模型偶尔会写选项原文而不是字母
      const matched = Object.entries(options).find(([, optionText]) => optionText === candidate)
      if (matched) letters.push(matched[0])
    }
  }
  return [...new Set(letters)].filter((letter) => keys.has(letter)).sort()
}

export function toTrueFalse(value: unknown): boolean | '' {
  if (typeof value === 'boolean') return value
  const key = text(value).toLowerCase().replace(/[。.!！]$/, '')
  if (['true', 't', '对', '正确', '√', '✓', '✔', '是', 'yes', 'y', '1'].includes(key)) return true
  if (['false', 'f', '错', '错误', '×', '✗', '✘', 'x', '否', 'no', 'n', '0'].includes(key)) return false
  return ''
}

export function freeTextAnswer(value: unknown) {
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('；')
  if (isRecord(value)) return JSON.stringify(value)
  return text(value)
}

export function answerFor(type: string, value: unknown, options: Record<string, string>): unknown {
  if (type === 'single') return choiceLetters(value, options)[0] ?? ''
  if (type === 'multiple') return choiceLetters(value, options)
  if (type === 'true-false') {
    // 原文判断题常写成“A、对 B、错”，答案给的是字母
    const letter = text(value).toUpperCase()
    return toTrueFalse(/^[A-Z]$/.test(letter) && options[letter] ? options[letter] : value)
  }
  return freeTextAnswer(value)
}

export const isEmptyAnswer = (value: unknown) => value == null || value === '' || (Array.isArray(value) && value.length === 0)

export function normalizeSubQuestion(raw: unknown, index: number, parentFormat: ContentFormat, parentAnswerFormat: ContentFormat): QuestionRecord | undefined {
  if (!isRecord(raw)) return undefined
  let type = normalizeType(raw.type)
  if (!(SUB_QUESTION_TYPES as readonly string[]).includes(type)) type = type === 'true-false' ? 'fill' : 'short-answer'
  const options = normalizeOptions(raw.options)
  if ((type === 'single' || type === 'multiple') && Object.keys(options).length < 2) type = 'short-answer'
  const content = text(raw.content ?? raw.question ?? raw.stem)
  if (!content) return undefined
  const answer = answerFor(type, raw.answer, options)
  const rawFormat = normalizeContentFormat(raw.format, hasMarkdown(content, ...Object.values(options)) ? 'markdown' : parentFormat)
  const format = rawFormat === 'text' ? 'markdown' : rawFormat
  const record: QuestionRecord = { id: index + 1, type, content, answer, format }
  if (Object.keys(options).length) record.options = options
  record.answerFormat = resolveFieldFormat(raw.answerFormat, answer, raw.format == null ? parentAnswerFormat : inheritedContentFormat(format))
  if (text(raw.codeLanguage)) record.codeLanguage = text(raw.codeLanguage)
  if (type === 'multiple' && Array.isArray(answer) && answer.length === 1) record.answer = answer
  return record
}

export function normalizeModelQuestion(raw: unknown, knownImages: Set<string>): Draft | undefined {
  if (!isRecord(raw)) return undefined
  const source = ['question', 'item', 'record'].map((key) => raw[key]).find(isRecord) ?? raw
  let type = normalizeType(source.type ?? source.questionType)
  let options = normalizeOptions(source.options)
  let content = text(source.content ?? source.question ?? source.stem ?? source.title)
  let scenario = text(source.scenario ?? source.material)
  if (type === 'compound' && !content) {
    content = scenario
    scenario = ''
  }
  const rawFormat = normalizeContentFormat(source.format)
  const format = rawFormat === 'text' ? 'markdown' : rawFormat
  const inheritedFormat = inheritedContentFormat(format)
  const parentAnswerFormat = resolveFieldFormat(source.answerFormat, source.answer, inheritedFormat)
  const subQuestions = Array.isArray(source.subQuestions)
    ? source.subQuestions.map((sub, index) => normalizeSubQuestion(sub, index, inheritedFormat, parentAnswerFormat)).filter((item): item is QuestionRecord => Boolean(item))
    : []

  if (type === 'compound' && !subQuestions.length) type = 'short-answer'
  if ((type === 'single' || type === 'multiple') && Object.keys(options).length < 2) type = 'short-answer'
  if (type === 'single' && choiceLetters(source.answer, options).length > 1) type = 'multiple'
  const answer = type === 'compound' ? '' : answerFor(type, source.answer ?? source.correctAnswer, options)
  // 判断题的“对/错”选项由界面固定渲染，不写入题库
  if (type === 'true-false' || (type !== 'single' && type !== 'multiple' && Object.keys(options).length < 2)) options = {}
  const explanation = text(source.explanation ?? source.analysis)
  const record: QuestionRecord = { type, content, answer }
  if (Object.keys(options).length) record.options = options
  if (explanation) record.explanation = explanation
  if (scenario) record.scenario = scenario
  if (subQuestions.length && type === 'compound') record.subQuestions = subQuestions

  const accepts = isRecord(source.answerDetail) ? source.answerDetail.accepts : source.accepts
  if (Array.isArray(accepts)) {
    const values = [...new Set(accepts.map(text).filter(Boolean))]
    if (values.length) record.answerDetail = { accepts: values }
  }

  const images = Array.isArray(source.images)
    ? [...new Set(source.images.map((item) => text(item).match(/img-\d+/)?.[0] ?? '').filter((id) => knownImages.has(id)))]
    : []
  if (images.length) record.images = images
  // 题目是截图、只剩题号时，给出可读的占位题干
  if (images.length && /^[\s(（]*(?:\d{1,4}\s*[.、．:：)）]?|题干缺失)?[\s)）]*$/.test(String(record.content))) record.content = '（题目见图）'

  record.format = format
  record.answerFormat = resolveFieldFormat(source.answerFormat, answer, inheritedFormat)
  if (explanation) record.explanationFormat = resolveFieldFormat(source.explanationFormat, explanation, inheritedFormat)
  if (scenario) record.scenarioFormat = resolveFieldFormat(source.scenarioFormat, scenario, inheritedFormat)
  if (text(source.codeLanguage)) record.codeLanguage = text(source.codeLanguage)

  const startLine = Number(source.startLine)
  const endLine = Number(source.endLine)
  return {
    record,
    startLine: Number.isInteger(startLine) && startLine > 0 ? startLine : 0,
    endLine: Number.isInteger(endLine) && endLine > 0 ? endLine : 0,
    sourceNumber: text(source.sourceNumber ?? source.number),
    section: '',
  }
}
