import type { AppMode, Question, SubAnswer } from '../types'
import type { AnswerSheetEntry } from './quizGrading'
import {
  ENDORSE_SESSION_PREFIX,
  EXAM_SESSION_PREFIX,
  PRACTICE_SESSION_PREFIX,
  SHUFFLE_PREF_PREFIX,
  SPECIALIZE_SESSION_PREFIX,
  WRONG_SESSION_PREFIX,
  isRestorePending,
} from '../constants/storageKeys'

export type SerializedAnswerSheetEntry = Omit<AnswerSheetEntry, 'subAnswers'> & {
  subAnswers?: [number, SubAnswer][] | Record<string, SubAnswer>
}

export function serializeAnswerSheet(sheet: Map<number, AnswerSheetEntry>): [number, SerializedAnswerSheetEntry][] {
  return Array.from(sheet.entries()).map(([number, entry]) => {
    const { subAnswers, ...rest } = entry
    return [number, subAnswers instanceof Map
      ? { ...rest, subAnswers: Array.from(subAnswers.entries()) }
      : rest]
  })
}

export function deserializeAnswerSheet(raw: [number, SerializedAnswerSheetEntry][]): Map<number, AnswerSheetEntry> {
  const map = new Map<number, AnswerSheetEntry>()
  for (const [number, entry] of raw) {
    if (Array.isArray(entry.subAnswers)) {
      map.set(number, { ...entry, subAnswers: new Map(entry.subAnswers) })
    } else if (entry.subAnswers && typeof entry.subAnswers === 'object') {
      const pairs = Object.entries(entry.subAnswers).map(([key, value]) => [Number(key), value] as const)
      map.set(number, { ...entry, subAnswers: new Map(pairs) })
    } else {
      map.set(number, {
        userAnswer: entry.userAnswer,
        isCorrect: entry.isCorrect,
        showResult: entry.showResult,
        subDrafts: entry.subDrafts,
      })
    }
  }
  return map
}

export function buildPracticeSessionKey(bankFile: string): string {
  return `${PRACTICE_SESSION_PREFIX}${bankFile}`
}

export function buildWrongSessionKey(bankFile: string, notebookId?: string): string {
  return `${WRONG_SESSION_PREFIX}${bankFile}${notebookId ? `_${notebookId}` : ''}`
}

export function buildShufflePrefKey(bankFile: string): string {
  return `${SHUFFLE_PREF_PREFIX}${bankFile}`
}

export function buildSpecializeSessionKey(bankFile: string, specializeTypes: string[]): string {
  return `${SPECIALIZE_SESSION_PREFIX}${bankFile}_${[...specializeTypes].sort().join('_')}`
}

export function buildSessionKey(
  mode: AppMode,
  bankFile: string,
  options: { notebookId?: string; specializeTypes?: string[] } = {},
): string | null {
  if (mode === 'practice') return buildPracticeSessionKey(bankFile)
  if (mode === 'wrong') return buildWrongSessionKey(bankFile, options.notebookId)
  if (mode === 'specialize') return buildSpecializeSessionKey(bankFile, options.specializeTypes ?? [])
  if (mode === 'exam') return EXAM_SESSION_PREFIX + bankFile
  if (mode === 'endorse') return ENDORSE_SESSION_PREFIX + bankFile
  return null
}

export interface RestoreSessionParams {
  storageKey: string
  questions: Question[]
  buildFallback: () => Question[]
  blockedSessions: Set<string>
}

export interface RestoreSessionResult {
  questions: Question[]
  answerSheet: Map<number, AnswerSheetEntry>
  currentQuestionIndex: number
  corrupted: boolean
}

/** 尝试从 localStorage 恢复 session，失败则调用 buildFallback 新建。 */
export function restoreSessionFromStorage({
  storageKey,
  questions,
  buildFallback,
  blockedSessions,
}: RestoreSessionParams): RestoreSessionResult {
  const raw = localStorage.getItem(storageKey)
  if (!raw) {
    return { questions: buildFallback(), answerSheet: new Map(), currentQuestionIndex: 0, corrupted: false }
  }
  try {
    const state = JSON.parse(raw)
    if (state.schemaVersion !== undefined && state.schemaVersion !== 2) throw new Error('不支持的进度版本')
    if (!Array.isArray(state.answers) || !Array.isArray(state.order)) throw new Error('进度结构错误')
    let answerSheet = state.answers ? deserializeAnswerSheet(state.answers) : new Map<number, AnswerSheetEntry>()
    if (state.order && Array.isArray(state.order)) {
      const qMap = new Map(questions.map((q) => [q.number, q]))
      const qs = state.order
        .map((n: number) => qMap.get(n))
        .filter(Boolean) as Question[]
      if (qs.length > 0) {
        const validNumbers = new Set(qs.map(question => question.number))
        answerSheet = new Map([...answerSheet].filter(([number]) => validNumbers.has(number)))
        const currentQuestionIndex = typeof state.currentIndex === 'number' ? state.currentIndex : 0
        return { questions: qs, answerSheet, currentQuestionIndex, corrupted: false }
      }
    }
    return { questions: buildFallback(), answerSheet: new Map(), currentQuestionIndex: 0, corrupted: false }
  } catch {
    blockedSessions.add(storageKey)
    return { questions: buildFallback(), answerSheet: new Map(), currentQuestionIndex: 0, corrupted: true }
  }
}

export interface WrongSessionRestoreParams {
  bankFile: string
  notebookId?: string
  questions: Question[]
  blockedSessions: Set<string>
}

export interface WrongSessionRestoreResult {
  answerSheet: Map<number, AnswerSheetEntry>
  currentQuestionIndex: number
  corrupted: boolean
  migrationFailed: boolean
}

/**
 * 恢复错题模式进度。旧版 bank 级进度只迁移到首个打开的错题本；
 * 损坏的进度会加入 blockedSessions，避免后续保存覆盖原始数据。
 */
export function restoreWrongSessionWithLegacyMigration({
  bankFile,
  notebookId,
  questions,
  blockedSessions,
}: WrongSessionRestoreParams): WrongSessionRestoreResult {
  const wrongStateKey = buildWrongSessionKey(bankFile, notebookId)
  const legacyKey = buildWrongSessionKey(bankFile)
  const answerSheet = new Map<number, AnswerSheetEntry>()
  let currentQuestionIndex = 0
  let migrationFailed = false
  let wrongRaw = localStorage.getItem(wrongStateKey)
  // The old bank-wide session belongs only to the first notebook opened after migration.
  if (!wrongRaw && wrongStateKey !== legacyKey) {
    wrongRaw = localStorage.getItem(legacyKey)
    if (wrongRaw) {
      try {
        localStorage.setItem(wrongStateKey, wrongRaw)
        localStorage.removeItem(legacyKey)
      } catch {
        migrationFailed = true
      }
    }
  }
  if (!wrongRaw) {
    return { answerSheet, currentQuestionIndex, corrupted: false, migrationFailed }
  }
  try {
    const wrongState = JSON.parse(wrongRaw)
    if (wrongState.answers && Array.isArray(wrongState.answers)) {
      const restored = deserializeAnswerSheet(wrongState.answers)
      const validNumbers = new Set(questions.map((q) => q.number))
      for (const [num, entry] of restored) {
        if (validNumbers.has(num)) {
          answerSheet.set(num, entry)
        }
      }
    }
    if (typeof wrongState.currentIndex === 'number') {
      currentQuestionIndex = wrongState.currentIndex
    }
    return { answerSheet, currentQuestionIndex, corrupted: false, migrationFailed }
  } catch {
    blockedSessions.add(wrongStateKey)
    return { answerSheet, currentQuestionIndex, corrupted: true, migrationFailed }
  }
}

export interface SaveBrowserSessionParams {
  mode: AppMode
  bankFile: string
  notebookId?: string
  specializeTypes: string[]
  answerSheet: Map<number, AnswerSheetEntry>
  currentQuestionIndex: number
  shuffledQuestions: Question[]
  blockedSessions: Set<string>
}

/** 立即写入浏览器 session；返回需要提示给用户的错误文本，成功返回 null。 */
export function saveBrowserSession({
  mode,
  bankFile,
  notebookId,
  specializeTypes,
  answerSheet,
  currentQuestionIndex,
  shuffledQuestions,
  blockedSessions,
}: SaveBrowserSessionParams): string | null {
  const key = buildSessionKey(mode, bankFile, { notebookId, specializeTypes })
  if (!key || blockedSessions.has(key) || isRestorePending()) return null
  try {
    localStorage.setItem(key, JSON.stringify({
      schemaVersion: 2, appVersion: '0.2.0', savedAt: Date.now(),
      bankFile,
      answers: serializeAnswerSheet(answerSheet),
      currentIndex: currentQuestionIndex,
      order: mode === 'wrong' ? [] : shuffledQuestions.map(q => q.number),
    }))
    return null
  } catch (error) {
    return '练习进度保存失败，请检查存储空间并及时备份：' + String(error)
  }
}
