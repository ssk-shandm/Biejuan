import { extractDocSignature, type DocSignature } from '../utils/examStructure'
import { renderPromptMessages, type LlmPromptConfig } from '../utils/llmFramework'
import type { ChatMessage } from './llmClient'
import { attachOrphanImages, buildChunks, mapWithConcurrency, mergeDrafts, resolveMaterialsText } from './converter/chunker'
import { isEmptyAnswer } from './converter/normalizer'
import { IMAGE_ANCHOR, QUESTION_START, toSourceLines } from './converter/sourceLines'
import { analyzeStructure, convertChunk, matchAnswerSections } from './converter/stages'
import type { ConvertOptions, ConvertResult, ConvertStats, PipelineContext, QuestionRecord } from './converter/types'

export type * from './converter/types'
export { buildChunks, resolveMaterialsText, toSourceLines }

/**
 * AI 驱动的题库转换流水线（与 UI 无关，可在浏览器和 Node 中运行）：
 *
 * 1. 文本按行编号；
 * 2. analyze：模型阅读整份文档的轮廓，划分题目区 / 答案区 / 无关区并命名题库；
 * 3. convert：题目区按行切块并发转换，模型为每道题标注起止行号；
 * 4. 本地按行号合并去重，并按图片锚点所在行补挂图片；
 * 5. answer-match：存在独立答案区时，由模型按题号回填答案和解析；
 * 6. 逐题 Schema 校验，失败的题目交给 repair Prompt 修复。
 *
 * 文档结构的理解全部交给模型；本地只负责分块、行号对账和格式校验。
 */
export async function convertDocumentToQuestionBank(options: ConvertOptions): Promise<ConvertResult> {
  const { client, framework, log, signal } = options
  const settings = framework.framework.input ?? {}
  const prompts = framework.prompts
  const convertPrompt = prompts.convert
  if (!convertPrompt) throw new Error('框架中缺少 convert Prompt')

  const lines = toSourceLines(options.sourceText)
  if (!lines.length) throw new Error('文档中没有可转换的文本')

  // ── 文档特征提取（不做格式假设，只统计特征供 AI 参考） ──
  let docSignature: DocSignature = {
    totalLines: lines.length, charCount: 0, structuralHeaders: [],
    numberingStyle: 'none', questionNumberSamples: [], optionMarkSamples: [],
    answerMarkerSamples: [], restatedQuestionLineCount: 0,
    estimatedAnswerStartLine: 0, hasQuestionRestatements: false, analysisMarkerSamples: [],
  }
  try {
    docSignature = extractDocSignature(lines)
    log('command', `signature --lines ${docSignature.totalLines} --numbering ${docSignature.numberingStyle} --answer-markers ${docSignature.answerMarkerSamples.length} --restatements ${docSignature.restatedQuestionLineCount}`)
    if (docSignature.estimatedAnswerStartLine) {
      log('info', `特征提示：可能在 ${docSignature.estimatedAnswerStartLine} 行附近开始有答案区（由 AI 最终确认）`)
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    log('warning', `文档特征提取失败，将由 AI 全权判断结构：${reason}`)
  }

  const lineByNumber = new Map(lines.map((line) => [line.number, line]))
  const imageLines = new Map<string, number>()
  for (const line of lines) for (const match of line.text.matchAll(IMAGE_ANCHOR)) imageLines.set(match[1]!, line.number)
  const knownImages = new Set(imageLines.keys())
  const concurrency = Math.max(1, settings.concurrency ?? 4)
  const stats: ConvertStats = { lines: lines.length, sections: 0, chunks: 0, failedRanges: [], questions: 0, answered: 0, answersMatched: 0, repaired: 0, dropped: 0, imagesAttached: 0 }

  const chat = async (prompt: LlmPromptConfig, variables: Record<string, string>, label: string) => {
    const messages = renderPromptMessages(prompt, variables) as ChatMessage[]
    const result = await client.chat(messages, {
      jsonMode: prompt.response?.jsonObject === true,
      thinking: prompt.request?.thinking,
      label,
      signal,
    })
    return result.content
  }

  const validateRecord = async (record: QuestionRecord) => {
    const probe = { ...record, id: 'q-probe', number: 1 }
    return options.validate([probe])
  }

  const context: PipelineContext = {
    client, framework, validate: options.validate, log,
    sourceName: options.sourceName, sourceText: options.sourceText,
    bankName: options.bankName, startNumber: options.startNumber,
    maxOutputTokens: options.maxOutputTokens, resolveImagePath: options.resolveImagePath, signal,
    settings, prompts, lines, lineByNumber, imageLines, knownImages, concurrency, stats, docSignature,
    chat, validateRecord, sections: [], title: '',
  }

  // 1. 结构分析
  const analysis = await analyzeStructure(context)
  const sections = analysis.sections
  context.sections = sections
  context.title = analysis.title
  stats.sections = sections.length
  for (const section of sections) {
    log('info', `  ${section.startLine}-${section.endLine} 行 [${section.role}] ${section.title}${section.hint ? `：${section.hint}` : ''}`)
  }

  // 2. 分块转换
  const outputBudget = Math.floor(options.maxOutputTokens * (settings.chunking?.outputTokenRatio ?? 0.6))
  const chunkLimit = Math.max(1200, Math.min(settings.chunking?.maxCharacters ?? 6000, outputBudget))
  const chunks = buildChunks(lines, sections, chunkLimit)
  stats.chunks = chunks.length
  log('command', `convert --chunks ${chunks.length} --chunk-chars ${chunkLimit} --concurrency ${concurrency}`)
  const chunkResults = await mapWithConcurrency(chunks, concurrency, async (chunk) => {
    try {
      const drafts = await convertChunk(context, chunk, 0)
      log('success', `[${chunk.label}] 识别 ${drafts.length} 道题`)
      return drafts
    } catch (error) {
      if (signal?.aborted) throw error
      const range = `${chunk.lines[0]!.number}-${chunk.lines.at(-1)!.number}`
      stats.failedRanges.push(range)
      // 列出该分段实际包含的疑似题号，便于用户判断丢了哪些题
      const previewNumbers = chunk.lines
        .filter((line) => QUESTION_START.test(line.text))
        .slice(0, 8)
        .map((line) => line.text.trim().slice(0, 24))
      const numberHint = previewNumbers.length ? `，该段疑似包含：${previewNumbers.join(' | ')}` : ''
      log('error', `[${chunk.label}] 转换失败，第 ${range} 行的题目将缺失${numberHint}`)
      log('error', `[${chunk.label}] 失败原因：${error instanceof Error ? error.message : String(error)}`)
      return []
    }
  })
  if (chunks.length && stats.failedRanges.length === chunks.length) throw new Error('所有分段均转换失败，请查看终端日志')

  // 3. 合并去重 + 图片补挂
  const drafts = mergeDrafts(chunkResults.flat(), log)
  attachOrphanImages(drafts, imageLines, sections, stats, log)
  if (!drafts.length) throw new Error('模型没有从文档中识别出任何题目')

  // 4. 独立答案区匹配
  await matchAnswerSections(context, drafts)

  // 5. 编号、图片路径与整体校验
  const bankName = (options.bankName?.trim() || analysis.title || options.sourceName.replace(/\.[^.]+$/, '').trim() || 'question-bank').slice(0, 80)
  const startNumber = Math.max(1, Math.floor(options.startNumber ?? 1))
  const questions = drafts.map((draft, index) => {
    const number = startNumber + index
    const { images, ...rest } = draft.record
    const record: QuestionRecord = { id: `q-${number}`, number, ...rest }
    if (Array.isArray(images) && images.length) record.images = images.map((id) => options.resolveImagePath(String(id), bankName))
    return record
  })
  const check = await options.validate(questions)
  if (!check.valid) throw new Error(`合并后的题库未通过 Schema 校验：\n${check.errors}`)
  stats.questions = questions.length
  stats.answered = questions.filter((question) => question.type === 'compound' || !isEmptyAnswer(question.answer)).length
  return { bankName, questions, stats }
}
