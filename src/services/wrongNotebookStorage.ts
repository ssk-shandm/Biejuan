import type { WrongQuestionEntry, WrongNotebook } from '../types'
import { showToast } from '../composables/useToast'
import { parseQuizNotebookData, validateQuizNotebookData } from '../utils/quizData'
import { COMBINED_FILE, COMBINED_LOCAL_KEY, isRestorePending } from '../constants/storageKeys'
import { isTauriRuntime } from '../utils/runtimeEnv'

const WRONG_ENTRIES_KEY = 'wrongEntriesDB'
const NOTEBOOKS_KEY = 'wrongNotebooksDB'
const ACTIVE_NOTEBOOK_KEY = 'activeWrongNotebook'
const GUESSED_KEY = 'guessedRightDB'

// ── 合并持久化（单文件，像 public/subjects/ 一样） ──
// Both reads and writes use the same Rust resolver, not two independent path APIs.
export async function readTauriNotebookFile(filename: string): Promise<string | null> {
  if (!isTauriRuntime()) return null
  const { invoke } = await import('@tauri-apps/api/core')
  return invoke<string | null>('read_app_document', { name: filename })
}

export async function writeTauriNotebookFile(filename: string, content: string): Promise<void> {
  if (!isTauriRuntime()) return
  const { invoke } = await import('@tauri-apps/api/core')
  await invoke('write_app_document', { name: filename, content })
}

// ── 从旧版 localStorage 迁移 ──
/**
 * 一次性迁移旧版分散的 localStorage 键到单个合并文档。
 * 只有目标校验和写入都成功后才删除旧题号键；失败时原始数据保持不变。
 */
export function migrateLegacyWrongNotebookStorage(): void {
  // 已有合并文档时不再触碰遗留键；迁移只提交一个 localStorage 文档。
  if (localStorage.getItem(COMBINED_LOCAL_KEY) !== null) return
  const oldWrongKey = 'wrongQuestionsDB'
  const oldData = localStorage.getItem(oldWrongKey)
  const rawEntries = localStorage.getItem(WRONG_ENTRIES_KEY)
  const rawNotebooks = localStorage.getItem(NOTEBOOKS_KEY)
  const rawGuessed = localStorage.getItem(GUESSED_KEY)
  const rawActive = localStorage.getItem(ACTIVE_NOTEBOOK_KEY)
  if ([oldData, rawEntries, rawNotebooks, rawGuessed, rawActive].every(raw => raw === null)) return

  const entries: WrongQuestionEntry[] = JSON.parse(rawEntries || '[]')
  if (!Array.isArray(entries)) throw new Error('旧版错题记录不是数组')
  if (oldData !== null) {
    const numbers: unknown = JSON.parse(oldData)
    if (!Array.isArray(numbers) || numbers.some(number => !Number.isSafeInteger(number) || number <= 0)) {
      throw new Error('旧版错题题号格式错误')
    }
    let id = entries.reduce((max, entry) => Math.max(max, entry.id), Date.now()) + 1
    for (const questionNumber of numbers) {
      entries.push({ id: id++, questionNumber, bankFile: '', addedAt: Date.now() })
    }
  }

  const notebooks: WrongNotebook[] = JSON.parse(rawNotebooks || '[]')
  if (!Array.isArray(notebooks)) throw new Error('旧版错题本不是数组')
  // 给没有 notebookId 的历史条目补上默认本；保持真实 bankFile，未知来源仅用于显示名称。
  for (const entry of entries) {
    if (entry.notebookId) continue
    let notebook = notebooks.find(item => item.bankFile === entry.bankFile)
    if (!notebook) {
      notebook = {
        id: 'nb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        name: (entry.bankFile || '(未知题库)') + ' 错题本',
        bankFile: entry.bankFile,
        createdAt: Date.now(),
      }
      notebooks.push(notebook)
    }
    entry.notebookId = notebook.id
  }

  const guessed: unknown = JSON.parse(rawGuessed || '[]')
  const data = validateQuizNotebookData({
    version: 1,
    notebooks,
    wrongEntries: entries,
    activeNotebookByBank: JSON.parse(rawActive || '{}'),
    guessedRight: Array.isArray(guessed)
      ? guessed.map(item => typeof item === 'number' ? { questionNumber: item, bankFile: '' } : item)
      : guessed,
  })
  localStorage.setItem(COMBINED_LOCAL_KEY, JSON.stringify({ ...data, savedAt: Date.now() }))
  // 必须在目标校验、写入均成功之后移除旧题号；其他遗留键保留供排错。
  if (oldData !== null) localStorage.removeItem(oldWrongKey)
}

/** 安全缓存浏览器副本，保留上一次有效副本与损坏原文。 */
export function cacheBrowserNotebookData(json: string, browserWritesBlocked: boolean): void {
  if (isRestorePending()) return
  if (browserWritesBlocked) return
  try {
    const old = localStorage.getItem(COMBINED_LOCAL_KEY)
    if (old !== null) {
      try {
        const previous = parseQuizNotebookData(old)
        const next = parseQuizNotebookData(json)
        delete previous.savedAt
        delete next.savedAt
        if (JSON.stringify(previous) !== JSON.stringify(next)) localStorage.setItem(COMBINED_LOCAL_KEY + '.previous', old)
      } catch {
        localStorage.setItem(COMBINED_LOCAL_KEY + '.damaged', old)
      }
    }
    localStorage.setItem(COMBINED_LOCAL_KEY, json)
  } catch (error) {
    console.warn('[quizStore] 浏览器写入失败:', error)
    showToast('错题本保存失败：浏览器存储不可用或空间不足。请及时导出备份并重试。')
  }
}

export interface NativeWriteQueue {
  enqueue(json: string): Promise<void>
  flush(): Promise<void>
}

/** 原生写入串行执行，失败后队列仍可接受后续重试，避免旧快照晚完成覆盖新数据。 */
export function createNativeWriteQueue({ isBlocked }: { isBlocked: () => boolean }): NativeWriteQueue {
  let queue: Promise<void> = Promise.resolve()
  let lastWriteError: unknown = null

  function enqueue(json: string): Promise<void> {
    if (isRestorePending()) return Promise.resolve()
    if (isBlocked()) return Promise.resolve()
    const write = queue.then(async () => {
      await writeTauriNotebookFile(COMBINED_FILE, json)
      lastWriteError = null
    })
    queue = write.catch(error => {
      lastWriteError = error
      console.warn('[quizStore] 本地文件写入失败:', error)
      showToast('错题本保存失败：本地文件写入失败。浏览器副本仍可用时可导出备份，请检查权限和磁盘空间后重试。')
    })
    return write
  }

  async function flush(): Promise<void> {
    await queue
    if (lastWriteError) throw lastWriteError
  }

  return { enqueue, flush }
}
