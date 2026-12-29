import { inheritedContentFormat, normalizeContentFormat } from '../../utils/contentFormat'
import { signatureToDescription } from '../../utils/examStructure'
import { LlmTruncatedError } from '../llmClient'
import { createChunk, findSection, mapWithConcurrency, resolveMaterialsText, sanitizeSections } from './chunker'
import { answerFor, isEmptyAnswer, isRecord, markdownContent, normalizeModelQuestion, parseJsonLoose, pickArray, resolveFieldFormat, text } from './normalizer'
import { IMAGE_ANCHOR, numbered } from './sourceLines'
import type { Chunk, Draft, PipelineContext, QuestionRecord, Section } from './types'

export async function analyzeStructure(context: PipelineContext): Promise<{ title: string; sections: Section[] }> {
  const fallback = {
    title: '',
    sections: [{ startLine: 1, endLine: context.lines.length, role: 'questions' as const, title: '', hint: '' }],
  }
  const prompt = context.prompts.analyze
  if (!prompt) return fallback

  const settings = context.settings
  const maxCharacters = settings.analysis?.maxCharacters ?? 120000
  const maxLineCharacters = settings.analysis?.maxLineCharacters ?? 160
  const windows: PipelineContext['lines'][] = []
  let current: PipelineContext['lines'] = []
  let size = 0
  for (const line of context.lines) {
    const cost = Math.min(line.text.length, maxLineCharacters) + 8
    if (size + cost > maxCharacters && current.length) {
      windows.push(current)
      current = []
      size = 0
    }
    current.push(line)
    size += cost
  }
  if (current.length) windows.push(current)

  // 特征摘要随每个窗口一起发给模型，帮助它少走弯路
  const signatureText = signatureToDescription(context.docSignature)
  context.log('command', `analyze --lines ${context.lines.length} --windows ${windows.length}`)
  try {
    const results = await mapWithConcurrency(windows, context.concurrency, async (window, index) => {
      const first = window[0]!.number
      const last = window.at(-1)!.number
      const content = await context.chat(prompt, {
        sourceName: context.sourceName,
        lineCount: String(context.lines.length),
        windowInfo: windows.length > 1
          ? `第 ${first}-${last} 行（全文分 ${windows.length} 次分析，这是第 ${index + 1} 次）`
          : `完整文档，第 ${first}-${last} 行`,
        outline: numbered(window, maxLineCharacters),
        docSignature: signatureText,
      }, windows.length > 1 ? `结构分析 ${index + 1}/${windows.length}` : '结构分析')
      const parsed = parseJsonLoose(content)
      const title = isRecord(parsed) ? text(parsed.title) : ''
      const documentType = isRecord(parsed) ? text(parsed.documentType) : ''
      const numberingStyle = isRecord(parsed) ? text(parsed.numberingStyle) : ''
      return { title, documentType, numberingStyle, sections: sanitizeSections(pickArray(parsed, ['sections']), first, last) }
    })
    const title = results.find((result) => result.title)?.title ?? ''
    if (title) context.log('success', `模型识别的题库名称：${title}`)
    context.documentType = results.find((result) => result.documentType)?.documentType || context.documentType
    context.numberingStyle = results.find((result) => result.numberingStyle)?.numberingStyle || context.numberingStyle
    if (context.documentType) {
      context.log('info', `文档类型：${context.documentType}${context.numberingStyle ? `，编号风格：${context.numberingStyle}` : ''}`)
    }
    return { title, sections: results.flatMap((result) => result.sections) }
  } catch (error) {
    if (context.signal?.aborted) throw error
    context.log('warning', `结构分析失败，将按整篇文档直接转换：${error instanceof Error ? error.message : String(error)}`)
    return fallback
  }
}

export async function convertChunk(context: PipelineContext, chunk: Chunk, depth: number): Promise<Draft[]> {
  const first = chunk.lines[0]!.number
  const last = chunk.lines.at(-1)!.number
  const chunkImages = chunk.lines.flatMap((line) => [...line.text.matchAll(IMAGE_ANCHOR)].map((match) => match[1]!))
  const sectionTitle = chunk.sections.map((section) => section.title).filter(Boolean).join(' / ')
  const sectionHint = chunk.sections.length > 1
    ? chunk.sections.map((section) => `第 ${section.startLine} 行起「${section.title || '未命名'}」：${section.hint || '无'}`).join('；')
    : chunk.sections[0]?.hint ?? ''
  // 把 analyze 推断出的区段特征原样传给转换器，让它按该区段的实际情况处理
  const sectionQuestionType = chunk.sections.map((section) => section.questionType).filter(Boolean).join(' / ')
  const sectionAnswerFormat = chunk.sections.map((section) => section.answerFormat).filter(Boolean).join(' / ')
  const sectionMaterialsRange = chunk.sections.map((section) => section.materialsRange).filter(Boolean).join(' / ')
  const materialsText = resolveMaterialsText(chunk, context.lines, context.sections) || '（无）'
  const variables = {
    bankName: context.bankName?.trim() || context.title || context.sourceName,
    sourceName: context.sourceName,
    documentType: context.documentType ?? '',
    sectionTitle,
    sectionHint,
    sectionQuestionType,
    sectionAnswerFormat,
    sectionMaterialsRange,
    materialsText,
    coreRange: `第 ${first} 行至第 ${last} 行`,
    imageManifestJson: JSON.stringify(chunkImages.map((id) => ({ id, line: context.imageLines.get(id) }))),
    sourceText: numbered(chunk.lines),
    continuationText: chunk.continuation.length ? numbered(chunk.continuation) : '（无）',
  }

  let raw: unknown[]
  try {
    const content = await context.chat(context.prompts.convert!, variables, chunk.label)
    raw = await parseOrRepairPayload(context, content, variables.sourceText, chunk.label)
  } catch (error) {
    if (error instanceof LlmTruncatedError && chunk.lines.length >= 4 && depth < 3) {
      const middle = Math.floor(chunk.lines.length / 2)
      context.log('warning', `[${chunk.label}] 输出被截断，拆成两段重新转换（第 ${first}-${last} 行）`)
      const left = createChunk(chunk.lines.slice(0, middle), `${chunk.label}.a`, context.lineByNumber, context.sections)
      left.continuation = [...chunk.lines.slice(middle), ...chunk.continuation].slice(0, 60)
      const right = { ...createChunk(chunk.lines.slice(middle), `${chunk.label}.b`, context.lineByNumber, context.sections), continuation: chunk.continuation }
      return [...await convertChunk(context, left, depth + 1), ...await convertChunk(context, right, depth + 1)]
    }
    throw error
  }

  const drafts: Draft[] = []
  const invalid: Array<{ raw: unknown; errors: string }> = []
  for (const item of raw) {
    const draft = normalizeModelQuestion(item, context.knownImages)
    if (!draft) continue
    if (draft.startLine && (draft.startLine < first || draft.startLine > last)) continue
    if (!draft.startLine) draft.startLine = first
    if (!draft.endLine || draft.endLine < draft.startLine) draft.endLine = draft.startLine
    draft.section = findSection(context.sections, draft.startLine)?.title ?? ''
    const check = await context.validateRecord(draft.record)
    if (check.valid) drafts.push(draft)
    else invalid.push({ raw: item, errors: check.errors })
  }
  if (invalid.length) drafts.push(...await repairQuestions(context, invalid, variables.sourceText, chunk.label, first, last))
  return drafts
}

export async function parseOrRepairPayload(context: PipelineContext, content: string, sourceText: string, label: string): Promise<unknown[]> {
  try {
    return pickArray(parseJsonLoose(content), ['questions', 'items', 'data'])
  } catch (error) {
    const prompt = context.prompts.repair
    if (!prompt) throw error
    context.log('warning', `[${label}] ${error instanceof Error ? error.message : String(error)}，尝试修复 JSON`)
    const repaired = await context.chat(prompt, { invalidOutput: content, validationErrors: String(error instanceof Error ? error.message : error), sourceText }, `${label} 修复`)
    context.stats.repaired += 1
    return pickArray(parseJsonLoose(repaired), ['questions', 'items', 'data'])
  }
}

export async function repairQuestions(
  context: PipelineContext,
  invalid: Array<{ raw: unknown; errors: string }>,
  sourceText: string,
  label: string,
  first: number,
  last: number,
) {
  const prompt = context.prompts.repair
  const maxAttempts = context.framework.framework.pipeline?.find((step) => step.id === 'repair')?.maxAttempts ?? 2
  let pending = invalid
  const fixed: Draft[] = []
  for (let attempt = 1; prompt && pending.length && attempt <= maxAttempts; attempt += 1) {
    context.log('command', `[${label}] repair --questions ${pending.length} --attempt ${attempt}/${maxAttempts}`)
    const errors = pending.map((item, index) => `第 ${index + 1} 题：${item.errors.replace(/\n/g, '；')}`).join('\n')
    let repaired: unknown[]
    try {
      const content = await context.chat(prompt, { invalidOutput: JSON.stringify({ questions: pending.map((item) => item.raw) }, null, 1), validationErrors: errors, sourceText }, `${label} 修复`)
      repaired = pickArray(parseJsonLoose(content), ['questions', 'items', 'data'])
    } catch (error) {
      if (context.signal?.aborted) throw error
      context.log('warning', `[${label}] 修复请求失败：${error instanceof Error ? error.message : String(error)}`)
      continue
    }
    const stillInvalid: typeof pending = []
    for (const item of repaired) {
      const draft = normalizeModelQuestion(item, context.knownImages)
      if (!draft) continue
      if (!draft.startLine || draft.startLine < first || draft.startLine > last) draft.startLine = draft.startLine || first
      if (!draft.endLine || draft.endLine < draft.startLine) draft.endLine = draft.startLine
      draft.section = findSection(context.sections, draft.startLine)?.title ?? ''
      const check = await context.validateRecord(draft.record)
      if (check.valid) {
        fixed.push(draft)
        context.stats.repaired += 1
      } else stillInvalid.push({ raw: item, errors: check.errors })
    }
    pending = stillInvalid
  }
  if (pending.length) {
    context.stats.dropped += pending.length
    // 逐条输出失败原因，避免只看到第一条而无法定位其余题目
    for (const item of pending) {
      const preview = text((item.raw as Record<string, unknown> | undefined)?.content
        ?? (item.raw as Record<string, unknown> | undefined)?.question
        ?? '').replace(/\s+/g, ' ').slice(0, 80)
      context.log('warning', `[${label}] 已丢弃题目${preview ? `「${preview}」` : ''}：${item.errors.replace(/\n/g, '；').slice(0, 300)}`)
    }
    context.log('warning', `[${label}] 共 ${pending.length} 道题修复 ${maxAttempts} 次后仍未通过校验，已丢弃（逐条原因见上）`)
  }
  return fixed
}

export async function matchAnswerSections(context: PipelineContext, drafts: Draft[]) {
  const answerSections = context.sections.filter((section) => section.role === 'answers')
  const prompt = context.prompts['answer-match']
  if (!answerSections.length || !prompt) return
  // Answers and explanations are independent: an inline answer must not suppress a separate explanation.
  type Target = { draft: Draft; key: string; subId?: number; type: string; preview: string; parent?: string; options: Record<string, string> }
  const targetNeedsMatch = (target: Target) => {
    const record = target.draft.record
    if (target.subId === undefined) return isEmptyAnswer(record.answer) || !text(record.explanation)
    const sub = (Array.isArray(record.subQuestions) ? record.subQuestions.filter(isRecord) : [])
      .find((item) => Number(item.id) === target.subId)
    if (!sub) return false
    return isEmptyAnswer(sub.answer) || !text(record.explanation)
  }
  const pending: Target[] = []
  drafts.forEach((draft, index) => {
    const record = draft.record
    const preview = text(record.content).replace(/\s+/g, ' ').slice(0, 140)
    if (record.type !== 'compound') {
      if (isEmptyAnswer(record.answer) || !text(record.explanation)) pending.push({
        draft, key: String(index + 1), type: String(record.type), preview,
        options: isRecord(record.options) ? record.options as Record<string, string> : {},
      })
      return
    }
    for (const sub of Array.isArray(record.subQuestions) ? record.subQuestions.filter(isRecord) : []) {
      if (!isEmptyAnswer(sub.answer) && text(record.explanation)) continue
      pending.push({
        draft, key: `${index + 1}.${sub.id}`, subId: Number(sub.id), type: String(sub.type), parent: preview,
        preview: text(sub.content).replace(/\s+/g, ' ').slice(0, 140),
        options: isRecord(sub.options) ? sub.options as Record<string, string> : {},
      })
    }
  })
  if (!pending.length) {
    context.log('info', '题目答案与解析均已提供，跳过答案区匹配')
    return
  }
  // 把特征提取阶段观察到的答案标记样式传给模型，帮助它少走弯路（模型仍可自行判断）
  const answerMarkerSamples = context.docSignature.answerMarkerSamples.join('；') || '（未检测到固定标记，请在原文中自行识别）'
  const batchSize = Math.max(10, context.settings.answerMatching?.batchSize ?? 80)
  const questionsJsonOf = (batch: Target[]) => JSON.stringify(batch.map((target) => {
    const optionPreview = Object.entries(target.options).slice(0, 2)
      .map(([key, value]) => `${key}. ${text(value).replace(/\s+/g, ' ').slice(0, 24)}`)
      .join(' | ')
    return {
      key: target.key,
      section: target.draft.section,
      sourceNumber: target.subId === undefined ? target.draft.sourceNumber : `${target.draft.sourceNumber}（${target.subId}）`,
      type: target.type,
      ...(target.parent ? { parent: target.parent } : {}),
      preview: target.preview,
      existingAnswer: target.subId === undefined ? target.draft.record.answer
        : (target.draft.record.subQuestions as QuestionRecord[]).find(sub => sub.id === target.subId)?.answer,
      needsExplanation: !text(target.draft.record.explanation),
      ...(Object.keys(target.options).length ? { optionKeys: Object.keys(target.options).join(''), optionPreview } : {}),
    }
  }))

  let explanationsMatched = 0
  const applyAnswerItems = async (batch: Target[], content: string) => {
    const byKey = new Map(batch.map((item) => [item.key, item]))
    for (const item of pickArray(parseJsonLoose(content), ['answers', 'items'])) {
      if (!isRecord(item)) continue
      const target = byKey.get(text(item.key))
      if (!target) continue
      const { draft } = target
      const record = draft.record
      const existingAnswer = target.subId === undefined ? record.answer
        : (record.subQuestions as QuestionRecord[]).find(sub => sub.id === target.subId)?.answer
      const needsAnswer = isEmptyAnswer(existingAnswer)
      const answer = needsAnswer ? answerFor(target.type, item.answer, target.options) : existingAnswer
      const explanation = text(item.explanation)
      if (isEmptyAnswer(answer) && !explanation) continue
      if (!needsAnswer && !explanation) continue
      let next: QuestionRecord
      if (target.subId === undefined) {
        next = {
          ...record,
          answer,
          answerFormat: needsAnswer ? resolveFieldFormat(item.answerFormat, answer,
            normalizeContentFormat(record.answerFormat, inheritedContentFormat(normalizeContentFormat(record.format)))) : record.answerFormat,
        }
        if (explanation && !text(record.explanation)) {
          next.explanation = explanation
          next.explanationFormat = resolveFieldFormat(item.explanationFormat, explanation,
            normalizeContentFormat(record.explanationFormat, inheritedContentFormat(normalizeContentFormat(record.format))))
        }
      } else {
        // 小问没有 explanation 字段，解析并入外层题目的解析
        const subQuestions = (record.subQuestions as QuestionRecord[]).map((sub) => sub.id === target.subId
          ? {
            ...sub,
            answer,
            answerFormat: needsAnswer ? resolveFieldFormat(item.answerFormat, answer,
              normalizeContentFormat(sub.answerFormat, inheritedContentFormat(normalizeContentFormat(sub.format)))) : sub.answerFormat,
          }
          : sub)
        next = { ...record, subQuestions }
        if (explanation) {
          const existingFormat = normalizeContentFormat(record.explanationFormat, inheritedContentFormat(normalizeContentFormat(record.format)))
          const explanationFormat = resolveFieldFormat(item.explanationFormat, explanation, 'text')
          const richText = existingFormat !== 'text' || explanationFormat !== 'text'
          next.explanation = [
            richText ? markdownContent(text(record.explanation), existingFormat) : text(record.explanation),
            `（${target.subId}）${richText ? markdownContent(explanation, explanationFormat) : explanation}`,
          ].filter(Boolean).join('\n')
          next.explanationFormat = richText ? 'markdown' : 'text'
        }
      }
      if ((await context.validateRecord(next)).valid) {
        draft.record = next
        if (needsAnswer && !isEmptyAnswer(answer)) context.stats.answersMatched += 1
        if (text(next.explanation) !== text(record.explanation)) explanationsMatched += 1
      }
    }
  }
  const runBatch = async (batch: Target[], answerText: string, answerHint: string, label: string) => {
    try {
      const content = await context.chat(prompt, { answerText, answerHint, answerMarkerSamples, questionsJson: questionsJsonOf(batch) }, label)
      await applyAnswerItems(batch, content)
    } catch (error) {
      if (context.signal?.aborted) throw error
      context.log('warning', `[${label}] 答案或解析补全失败，这批题目保留原内容：${error instanceof Error ? error.message : String(error)}`)
    }
  }

  const answerBlocks = answerSections.map((section) => ({
    section,
    lines: context.lines.slice(section.startLine - 1, section.endLine),
  }))
  const fullAnswerText = answerBlocks.map((block) => numbered(block.lines)).join('\n')
  const fullAnswerHint = answerSections.map((section) => `第 ${section.startLine}-${section.endLine} 行「${section.title}」${section.hint ? `：${section.hint}` : ''}`).join('；')
  const SHARD_THRESHOLD = 30000
  const MAX_WINDOW_CHARACTERS = 12000
  const OVERLAP_LINES = 2
  if (fullAnswerText.length > SHARD_THRESHOLD && answerBlocks.length > 1) {
    // 超长多区段答案区：按区段/行分窗并保留少量重叠，逐窗匹配尚未补齐答案或解析的题目
    const windows: Array<{ text: string; hint: string }> = []
    for (const block of answerBlocks) {
      let start = 0
      while (start < block.lines.length) {
        let end = start
        let size = 0
        while (end < block.lines.length) {
          const line = block.lines[end]!
          const cost = line.text.length + String(line.number).length + 3
          if (size + cost > MAX_WINDOW_CHARACTERS && end > start) break
          size += cost
          end += 1
        }
        const slice = block.lines.slice(start, end)
        const firstLine = slice[0]!.number
        const lastLine = slice.at(-1)!.number
        windows.push({
          text: numbered(slice),
          hint: `第 ${firstLine}-${lastLine} 行「${block.section.title}」${block.section.hint ? `：${block.section.hint}` : ''}`,
        })
        if (end >= block.lines.length) break
        start = Math.max(start + 1, end - OVERLAP_LINES)
      }
    }
    context.log('command', `answer-match --questions ${pending.length} --answer-shards ${windows.length}`)
    for (let index = 0; index < windows.length; index += 1) {
      const remaining = pending.filter(targetNeedsMatch)
      if (!remaining.length) break
      const window = windows[index]!
      const batches: Target[][] = []
      for (let offset = 0; offset < remaining.length; offset += batchSize) batches.push(remaining.slice(offset, offset + batchSize))
      await mapWithConcurrency(batches, context.concurrency, async (batch, batchIndex) => {
        const label = `答案匹配 ${index + 1}/${windows.length}${batches.length > 1 ? `-${batchIndex + 1}/${batches.length}` : ''}`
        await runBatch(batch, window.text, window.hint, label)
      })
    }
  } else {
    const batches: Target[][] = []
    for (let index = 0; index < pending.length; index += batchSize) batches.push(pending.slice(index, index + batchSize))
    context.log('command', `answer-match --questions ${pending.length} --batches ${batches.length}`)
    await mapWithConcurrency(batches, context.concurrency, async (batch, index) => {
      const label = batches.length > 1 ? `答案匹配 ${index + 1}/${batches.length}` : '答案匹配'
      await runBatch(batch, fullAnswerText, fullAnswerHint, label)
    })
  }
  context.log('success', `答案区匹配完成：${context.stats.answersMatched}/${pending.length} 道题补全答案`)
  if (explanationsMatched) context.log('success', `独立解析补全 ${explanationsMatched} 项`)
}
