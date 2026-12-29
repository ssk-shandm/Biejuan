export const DATA_VERSION_KEY = 'exam-data-version'
export const DATA_RESTORE_LOCK = 'exam-restore-pending'
export const COMBINED_LOCAL_KEY = 'wrongNotebookData_v2'
export const COMBINED_FILE = 'quiz-data.json'
export const LAST_BANK_KEY = 'lastBank'
export const FEEDBACK_RATE_LIMIT_KEY = 'biejuan.feedback.rate-limit.v1'

export const PRACTICE_SESSION_PREFIX = 'practice_session_'
export const WRONG_SESSION_PREFIX = 'wrong_session_'
export const SPECIALIZE_SESSION_PREFIX = 'specialize_session_'
export const EXAM_SESSION_PREFIX = 'exam_session_'
export const ENDORSE_SESSION_PREFIX = 'endorse_session_'
export const SHUFFLE_PREF_PREFIX = 'practice_shuffle_pref_'

export const SESSION_KEY_PREFIXES = [
  PRACTICE_SESSION_PREFIX,
  WRONG_SESSION_PREFIX,
  SPECIALIZE_SESSION_PREFIX,
  EXAM_SESSION_PREFIX,
  ENDORSE_SESSION_PREFIX,
  SHUFFLE_PREF_PREFIX,
] as const

export const LEARNING_STORAGE_KEYS: readonly string[] = [
  COMBINED_LOCAL_KEY,
  LAST_BANK_KEY,
  'darkMode',
  'desktopQuizPresentation',
  'autoCheckUpdates',
  'plantUmlServerOverride',
  'bankSources_v2',
]

export function isRestorePending(): boolean {
  if (typeof localStorage === 'undefined') return false
  try {
    return Boolean(localStorage.getItem(DATA_RESTORE_LOCK))
  } catch {
    return false
  }
}
