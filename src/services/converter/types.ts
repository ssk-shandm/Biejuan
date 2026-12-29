import type { DocSignature } from '../../utils/examStructure'
import type { LlmFrameworkConfig, LlmPromptConfig, LoadedLlmFramework } from '../../utils/llmFramework'
import type { LlmClient, LlmLogger } from '../llmClient'

export type QuestionRecord = Record<string, unknown>
export type ValidationResult = { valid: boolean; errors: string }
export type BankValidator = (value: unknown) => ValidationResult | Promise<ValidationResult>

export type ConvertOptions = {
  client: LlmClient
  framework: LoadedLlmFramework
  validate: BankValidator
  log: LlmLogger
  sourceName: string
  sourceText: string
  /** 用户指定的题库名称；为空时使用模型分析得到的名称 */
  bankName?: string
  startNumber?: number
  maxOutputTokens: number
  /** 图片 id（img-001）→ 最终写入题库的路径；在题库名称确定后调用 */
  resolveImagePath: (imageId: string, bankName: string) => string
  signal?: AbortSignal
}

export type ConvertStats = {
  lines: number
  sections: number
  chunks: number
  failedRanges: string[]
  questions: number
  answered: number
  answersMatched: number
  repaired: number
  dropped: number
  imagesAttached: number
}

export type ConvertResult = { bankName: string; questions: QuestionRecord[]; stats: ConvertStats }

export type SourceLine = { number: number; text: string }

export type SectionRole = 'questions' | 'answers' | 'materials' | 'mixed-content' | 'ignore'

export type Section = {
  startLine: number
  endLine: number
  role: SectionRole
  title: string
  hint: string
  /** analyze 为该区段推断的题型，仅作提示传给 convert */
  questionType?: string
  /** analyze 推断的答案格式，仅作提示传给 answer-match */
  answerFormat?: string
  /** 题目依赖的材料所在行范围（如阅读文章） */
  materialsRange?: string
}

export type Chunk = { label: string; lines: SourceLine[]; continuation: SourceLine[]; sections: Section[] }

export type Draft = {
  record: QuestionRecord
  startLine: number
  endLine: number
  sourceNumber: string
  section: string
}

export interface PipelineContext {
  client: LlmClient
  framework: LoadedLlmFramework
  validate: BankValidator
  log: LlmLogger
  sourceName: string
  sourceText: string
  bankName?: string
  startNumber?: number
  maxOutputTokens: number
  resolveImagePath: (imageId: string, bankName: string) => string
  signal?: AbortSignal
  settings: NonNullable<LlmFrameworkConfig['input']>
  prompts: LoadedLlmFramework['prompts']
  lines: SourceLine[]
  lineByNumber: Map<number, SourceLine>
  imageLines: Map<string, number>
  knownImages: Set<string>
  concurrency: number
  stats: ConvertStats
  docSignature: DocSignature
  documentType?: string
  numberingStyle?: string
  chat: (prompt: LlmPromptConfig, variables: Record<string, string>, label: string) => Promise<string>
  validateRecord: (record: QuestionRecord) => Promise<ValidationResult>
  sections: Section[]
  title: string
}
