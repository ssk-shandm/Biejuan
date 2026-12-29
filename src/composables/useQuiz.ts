import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { AppMode, Question, SubAnswer, UserAnswer } from '../types'
import { persistLearningState } from '../services/learningPersistence'
import { GENERATED_BANKS_CHANGED } from '../services/generatedBankStorage'
import { PUBLIC_BANKS_CHANGED } from '../services/publicBankWriter'
import { useQuizStore } from '../stores/quizStore'
import { saveExportBlob } from '../services/fileService'
import { showToast, showConfirm } from './useToast'
import { ENDORSE_SESSION_PREFIX, EXAM_SESSION_PREFIX, LAST_BANK_KEY, SPECIALIZE_SESSION_PREFIX } from '../constants/storageKeys'
import type { AnswerSheetEntry } from '../utils/quizGrading'
import { checkAnswer, checkSubAnswer, gradeExamQuestions, isAutoSubmitQuestion } from '../utils/quizGrading'
import {
  buildPracticeSessionKey,
  buildShufflePrefKey,
  buildSpecializeSessionKey,
  buildWrongSessionKey,
  restoreSessionFromStorage,
  restoreWrongSessionWithLegacyMigration,
  saveBrowserSession as saveBrowserSessionToStorage,
} from '../utils/quizSessionStorage'
import { banks, useBankCatalog } from './useBankCatalog'
import { useWrongImportDialog } from './useWrongImportDialog'

export type { BankEntry } from './useBankCatalog'
export type { AnswerSheetEntry }
export { banks }

const QUESTION_TYPES: Question['type'][] = [
  '单选题',
  '多选题',
  '判断题',
  '填空题',
  '简答题',
  '程序分析题',
  '编程题',
  '综合题',
  '综合应用题',
]

const QUIZ_MODES = ['practice', 'exam', 'endorse', 'wrong', 'specialize'] as const

function shuffleArray<T>(array: T[]): T[] {
  for (let i = array.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[array[i], array[j]] = [array[j]!, array[i]!]
  }
  return array
}

function getQuestionsByTypes(types: string[], source: Question[]): Question[] {
  const selected = new Set(types)
  return source.filter((question) => selected.has(question.type))
}

export function useQuiz() {
  const quizStore = useQuizStore()

  // ── 核心状态 ──
  const shuffledQuestions = shallowRef<Question[]>([])
  const currentQuestionIndex = ref(0)
  const score = ref(0)
  const appMode = ref<AppMode>('start')
  const answerSheet = ref(new Map<number, AnswerSheetEntry>())
  const renderError = ref('')
  const specializeTypes = ref<string[]>([])
  const shuffleEnabled = ref(false)
  const wrongDisplayEntryIds = ref<number[]>([])

  const {
    isLoading, isRefreshingBanks, questions, currentBankFile, availableQuestionTypes,
    allBanks, refreshBanks, loadQuestions, handlePublicBankChange, handleGeneratedBankChange,
    importExternalBank, handleExternalBankFileImport,
  } = useBankCatalog({
    onBankRefreshed: () => {
      shuffledQuestions.value = []
      answerSheet.value.clear()
      currentQuestionIndex.value = 0
    },
  })

  const {
    fileInput, pendingImportQuestions, showImportDialog, importDialogNewNotebookName,
    importDialogChoice, importDialogTargetNotebook, canConfirmImport,
    importWrongQuestions, handleFileImport, confirmImportToNew, confirmImportToExisting,
    doConfirmImport, cancelImport,
  } = useWrongImportDialog(currentBankFile)

  // ── 计算属性 ──
  const practiceStateKey = computed(() => buildPracticeSessionKey(currentBankFile.value))
  const wrongStateKey = computed(() => buildWrongSessionKey(currentBankFile.value, quizStore.getActiveNotebook(currentBankFile.value)?.id))
  const shufflePrefKey = computed(() => buildShufflePrefKey(currentBankFile.value))
  const totalQuestions = computed(() => shuffledQuestions.value.length)
  const wrongCount = computed(() => quizStore.wrongEntries.filter((e) => e.bankFile === currentBankFile.value).length)

  /** 收集当前答题会话里答错（含复合题子题答错）和标记蒙对的题号。 */
  function collectSessionWrongNumbers(): Set<number> {
    const numbers = new Set<number>()
    const bankFile = currentBankFile.value
    for (const q of shuffledQuestions.value) {
      const entry = answerSheet.value.get(q.number)
      if (entry?.isCorrect === false) numbers.add(q.number)
      if (entry?.subAnswers) {
        for (const sub of entry.subAnswers.values()) {
          if (sub.isCorrect === false) {
            numbers.add(q.number)
            break
          }
        }
      }
      if (quizStore.isGuessedRight(q.number, bankFile)) numbers.add(q.number)
    }
    return numbers
  }

  /** 当前题库显式活跃错题本的题号集合；无显式活跃标记时返回空集（不 fallback 到历史错题本）。 */
  function collectActiveNotebookWrongNumbers(): Set<number> {
    const bankFile = currentBankFile.value
    const activeId = quizStore.activeNotebookByBank[bankFile]
    if (!activeId) return new Set()
    return new Set(
      quizStore.wrongEntries
        .filter((e) => e.notebookId === activeId && e.bankFile === bankFile)
        .map((e) => e.questionNumber),
    )
  }

  /** 非错题模式下可导出的错题题号：当前会话错题/蒙对题 ∪ 显式活跃错题本。 */
  function collectExportableWrongNumbers(): Set<number> {
    const numbers = collectSessionWrongNumbers()
    for (const number of collectActiveNotebookWrongNumbers()) numbers.add(number)
    return numbers
  }

  const exportableWrongCount = computed(() => {
    if (appMode.value === 'wrong') {
      return quizStore.getWrongEntriesByBank(currentBankFile.value).length
    }
    if (appMode.value === 'practice' || appMode.value === 'specialize' || appMode.value === 'exam') {
      return collectExportableWrongNumbers().size
    }
    return 0
  })

  // ── helpers ──
  const blockedSessions = new Set<string>()
  let sessionSaveTimer: ReturnType<typeof setTimeout> | null = null

  function restoreOrBuild(key: string, buildFn: () => Question[]): Question[] {
    const restored = restoreSessionFromStorage({
      storageKey: key,
      questions: questions.value,
      buildFallback: buildFn,
      blockedSessions,
    })
    answerSheet.value = restored.answerSheet
    currentQuestionIndex.value = restored.currentQuestionIndex
    if (restored.corrupted) {
      showToast('练习进度损坏，原数据已保留；当前可临时练习，请导出备份或明确重置后再保存。')
    }
    return restored.questions
  }

  function saveBrowserSession() {
    const error = saveBrowserSessionToStorage({
      mode: appMode.value,
      bankFile: currentBankFile.value,
      notebookId: appMode.value === 'wrong' ? quizStore.getActiveNotebook(currentBankFile.value)?.id : undefined,
      specializeTypes: specializeTypes.value,
      answerSheet: answerSheet.value,
      currentQuestionIndex: currentQuestionIndex.value,
      shuffledQuestions: shuffledQuestions.value,
      blockedSessions,
    })
    if (error) showToast(error)
  }

  // ── 模式切换 ──
  function handleBankChange(newFileName: string) {
    if (isRefreshingBanks.value) return
    if (newFileName === currentBankFile.value) return
    flushSessionSave()
    answerSheet.value.clear()
    currentQuestionIndex.value = 0
    window.history.pushState({ mode: 'start', bank: newFileName }, '', '')
    try { localStorage.setItem(LAST_BANK_KEY, newFileName) } catch { /* 忽略 */ }
    loadQuestions(newFileName)
  }

  function handleBackToHome() {
    flushSessionSave()
    if (appMode.value !== 'start') appMode.value = 'start'
  }

  function handleStartSpecialize(types: string[]) {
    if (types.length === 0) return
    specializeTypes.value = types
    handleStartGame('specialize', true)
  }

  function handleStartGame(mode: AppMode, pushState = true) {
    renderError.value = ''
    if (mode === 'start' || !mode) { handleBackToHome(); return }

    // 管理/设置页面：直接切换，不初始化题目。
    if (mode === 'wrong-manage' || mode === 'settings' || mode === 'about') {
      flushSessionSave()
      appMode.value = mode
      if (pushState) {
        window.history.pushState({ mode, bank: currentBankFile.value }, '', '')
      }
      return
    }

    // 防御：题库未加载时阻止进入
    if (isRefreshingBanks.value || questions.value.length === 0) {
      showToast('题库尚未加载完成，请稍后再试。')
      return
    }

    if (pushState) {
      const st: Record<string, unknown> = { mode, bank: currentBankFile.value }
      if (mode === 'specialize') st.specializeTypes = [...specializeTypes.value]
      window.history.pushState(st, '', '')
    }

    score.value = 0
    let temp: Question[] = []

    // restore shuffle pref
    const savedShuffle = localStorage.getItem(shufflePrefKey.value)
    shuffleEnabled.value = savedShuffle === 'true'

    if (mode === 'practice') {
      temp = restoreOrBuild(practiceStateKey.value, () =>
        shuffleEnabled.value
          ? shuffleArray([...questions.value])
          : [...questions.value].sort((a, b) => a.number - b.number),
      )
    } else if (mode === 'wrong') {
      answerSheet.value.clear()
      currentQuestionIndex.value = 0
      const entries = quizStore.getWrongEntriesByBank(currentBankFile.value)
      if (entries.length > 0) {
        const qMap = new Map(questions.value.map((q) => [q.number, q]))
        const pairs = entries
          .map((e) => ({ q: qMap.get(e.questionNumber), id: e.id }))
          .filter((p): p is { q: Question; id: number } => p.q !== undefined)
        if (shuffleEnabled.value) {
          const shuf = shuffleArray([...pairs])
          temp = shuf.map((p) => p.q)
          wrongDisplayEntryIds.value = shuf.map((p) => p.id)
        } else {
          temp = pairs.map((p) => p.q)
          wrongDisplayEntryIds.value = pairs.map((p) => p.id)
        }
      } else {
        wrongDisplayEntryIds.value = []
      }
      // 恢复错题模式的答题记录
      const restored = restoreWrongSessionWithLegacyMigration({
        bankFile: currentBankFile.value,
        notebookId: quizStore.getActiveNotebook(currentBankFile.value)?.id,
        questions: temp,
        blockedSessions,
      })
      if (restored.migrationFailed) showToast('错题进度迁移保存失败，原进度已保留，请检查存储空间。')
      if (restored.corrupted) showToast('错题练习进度损坏，原数据已保留；请明确清空答题记录后再保存新进度。')
      answerSheet.value = restored.answerSheet
      currentQuestionIndex.value = restored.currentQuestionIndex
    } else if (mode === 'specialize') {
      if (specializeTypes.value.length === 0 && !pushState) {
        const saved = Object.keys(localStorage).filter((k) =>
          k.startsWith(`${SPECIALIZE_SESSION_PREFIX}${currentBankFile.value}_`),
        )
        if (saved.length > 0) {
          specializeTypes.value = availableQuestionTypes.value.length > 0
            ? [...availableQuestionTypes.value]
            : [...QUESTION_TYPES]
        }
      }
      const key = buildSpecializeSessionKey(currentBankFile.value, specializeTypes.value)
      temp = restoreOrBuild(key, () =>
        shuffleEnabled.value
          ? shuffleArray(getQuestionsByTypes(specializeTypes.value, questions.value))
          : getQuestionsByTypes(specializeTypes.value, [...questions.value]).sort((a, b) => a.number - b.number),
      )
    } else {
      temp = restoreOrBuild((mode === 'exam' ? EXAM_SESSION_PREFIX : ENDORSE_SESSION_PREFIX) + currentBankFile.value, () => {
        const selected = shuffleArray([...questions.value])
        return mode === 'exam' ? selected.slice(0, 60) : selected
      })
    }

    // 仅对练习/专项模式兜底：筛选后无题目时回退到全部题目。
    // 错题模式筛空属正常情况（错题本为空或题号在当前题库不存在），
    // 应回退到空列表，而非把全部题目塞进错题模式。
    if (temp.length === 0 && questions.value.length > 0 && mode !== 'wrong') {
      console.warn('handleStartGame: 筛选后题目为空，回退到全部题目')
      temp = [...questions.value]
    }

    shuffledQuestions.value = temp
    const restoredIndex = Number.isInteger(currentQuestionIndex.value) ? currentQuestionIndex.value : 0
    currentQuestionIndex.value = Math.max(0, Math.min(restoredIndex, temp.length - 1))
    appMode.value = mode
    nextTick(() => window.scrollTo(0, 0))
  }

  // ── session 持久化（debounced，避免每次按键都序列化整个 Map）──
  function scheduleSessionSave() {
    saveBrowserSession()
    if (sessionSaveTimer) clearTimeout(sessionSaveTimer)
    sessionSaveTimer = setTimeout(() => {
      sessionSaveTimer = null
      void persistLearningState().catch(() => { /* The global save-error handler reports failures. */ })
    }, 500)
  }
  function flushSessionSave() {
    if (sessionSaveTimer) { clearTimeout(sessionSaveTimer); sessionSaveTimer = null }
    saveBrowserSession()
    void persistLearningState().catch(() => { /* The global save-error handler reports failures. */ })
  }
  function saveWhenHidden() { if (document.visibilityState === 'hidden') flushSessionSave() }

  // ── 错题条目监听（增量更新） ──
  watch(
    () => quizStore.wrongEntries,
    () => {
      if (appMode.value !== 'wrong') return
      const entries = quizStore.getWrongEntriesByBank(currentBankFile.value)
      if (entries.length === 0) {
        shuffledQuestions.value = []
        wrongDisplayEntryIds.value = []
        currentQuestionIndex.value = 0
        return
      }
      const qMap = new Map(questions.value.map((q) => [q.number, q]))
      const newPairs = entries
        .map((e) => ({ q: qMap.get(e.questionNumber), id: e.id }))
        .filter((p): p is { q: Question; id: number } => p.q !== undefined)
      const newIdSet = new Set(newPairs.map((p) => p.id))
      const newQMap = new Map(newPairs.map((p) => [p.id, p.q]))
      const oldIds = wrongDisplayEntryIds.value
      const keptIds = oldIds.filter((id) => newIdSet.has(id))

      if (shuffleEnabled.value) {
        const oldIdSet = new Set(oldIds)
        const freshIds = newPairs.map((p) => p.id).filter((id) => !oldIdSet.has(id))
        const allIds = [...keptIds, ...freshIds]
        shuffledQuestions.value = allIds.map((id) => newQMap.get(id)!).filter(Boolean)
        wrongDisplayEntryIds.value = allIds
      } else {
        shuffledQuestions.value = newPairs.map((p) => p.q)
        wrongDisplayEntryIds.value = newPairs.map((p) => p.id)
      }
      if (currentQuestionIndex.value >= shuffledQuestions.value.length) {
        currentQuestionIndex.value = Math.max(0, shuffledQuestions.value.length - 1)
      }
    },
    { deep: true },
  )

  // ── 答案判分 ──
  function handleAnswerUpdate(answer: UserAnswer, q: Question) {
    if (appMode.value === 'endorse') return
    const n = q.number
    const isAuto = isAutoSubmitQuestion(appMode.value, q)
    if (isAuto) {
      answerSheet.value.set(n, { userAnswer: answer, isCorrect: checkAnswer(q, answer), showResult: true })
    } else {
      const old = answerSheet.value.get(n)
      const shouldReset = old?.showResult === true
      answerSheet.value.set(n, { userAnswer: answer, isCorrect: shouldReset ? null : (old?.isCorrect ?? null), showResult: shouldReset ? false : (old?.showResult ?? false) })
    }
    // 调度 session 持久化
    scheduleSessionSave()
  }

  function handleSubmit(q: Question) {
    if (!q) return
    const ans = answerSheet.value.get(q.number)?.userAnswer
    if (!ans || (Array.isArray(ans) && ans.length === 0)) { showToast('请先输入或选择一个答案！'); return }
    // 简答题不评判正确/错误，始终显示参考答案
    const isShort = q.type === '简答题'
    answerSheet.value.set(q.number, { userAnswer: ans, isCorrect: isShort ? null : checkAnswer(q, ans), showResult: true })
    scheduleSessionSave()
  }

  function handleCompoundSubmit(q: Question, subs: Map<number, SubAnswer>) {
    const subQs = q.subQuestions || []
    let correctCount = 0
    for (const s of subQs) {
      const ua = subs.get(s.id)?.userAnswer || ''
      const ok = checkSubAnswer(s, ua)
      subs.set(s.id, { userAnswer: ua, isCorrect: ok })
      if (ok) correctCount++
    }
    answerSheet.value.set(q.number, {
      userAnswer: `复合题: ${correctCount}/${subQs.length} 正确`,
      isCorrect: correctCount === subQs.length,
      showResult: true,
      subAnswers: subs,
    })
    scheduleSessionSave()
  }

  function handleSubAnswerUpdate(q: Question, subId: number, answer: string) {
    if (appMode.value === 'endorse' || !q.subQuestions?.some(sub => sub.id === subId)) return
    const old = answerSheet.value.get(q.number)
    if (old?.subAnswers?.has(subId)) return
    answerSheet.value.set(q.number, {
      userAnswer: old?.userAnswer ?? null,
      isCorrect: old?.isCorrect ?? null,
      showResult: old?.showResult ?? false,
      subAnswers: old?.subAnswers,
      subDrafts: { ...old?.subDrafts, [subId]: answer },
    })
    scheduleSessionSave()
  }

  function handleSubSubmit(q: Question, subId: number, ua: string) {
    const subs = q.subQuestions || []
    const sub = subs.find((s) => s.id === subId)
    if (!sub) return
    const ok = checkSubAnswer(sub, ua)
    const old = answerSheet.value.get(q.number)
    const oldSub = old?.subAnswers
    const map = oldSub instanceof Map ? new Map(oldSub) : new Map<number, SubAnswer>()
    map.set(subId, { userAnswer: ua, isCorrect: ok })
    let cc = 0
    for (const s of subs) { if (map.get(s.id)?.isCorrect === true) cc++ }
    answerSheet.value.set(q.number, {
      userAnswer: `复合题: ${cc}/${subs.length} 正确`,
      isCorrect: map.size === subs.length ? cc === subs.length : null,
      showResult: old?.showResult || false,
      subAnswers: map,
      subDrafts: old?.subDrafts,
    })
    scheduleSessionSave()
  }

  function submitExam() {
    if (appMode.value !== 'exam') return
    score.value = gradeExamQuestions(shuffledQuestions.value, answerSheet.value)
    localStorage.removeItem(EXAM_SESSION_PREFIX + currentBankFile.value)
    appMode.value = 'review'
    void persistLearningState().catch(() => {})
  }

  // ── 工具栏操作 ──
  function handleToggleShuffle() {
    if (shuffleEnabled.value) {
      if (appMode.value === 'wrong') {
        const entries = quizStore.getWrongEntriesByBank(currentBankFile.value)
        const qMap = new Map(questions.value.map((q) => [q.number, q]))
        const pairs = entries.map((e) => ({ q: qMap.get(e.questionNumber), id: e.id })).filter((p): p is { q: Question; id: number } => p.q !== undefined)
        shuffledQuestions.value = pairs.map((p) => p.q)
        wrongDisplayEntryIds.value = pairs.map((p) => p.id)
      } else {
        shuffledQuestions.value = [...shuffledQuestions.value].sort((a, b) => a.number - b.number)
      }
    } else {
      if (appMode.value === 'specialize' && specializeTypes.value.length > 0) {
        shuffledQuestions.value = shuffleArray(getQuestionsByTypes(specializeTypes.value, questions.value))
      } else if (appMode.value === 'wrong') {
        const cur = shuffledQuestions.value.map((q, i) => ({ q, id: wrongDisplayEntryIds.value[i] ?? 0 }))
        const shuf = shuffleArray([...cur])
        shuffledQuestions.value = shuf.map((p) => p.q)
        wrongDisplayEntryIds.value = shuf.map((p) => p.id)
      } else {
        shuffledQuestions.value = shuffleArray([...questions.value])
      }
    }
    shuffleEnabled.value = !shuffleEnabled.value
    currentQuestionIndex.value = 0
    scheduleSessionSave()
    localStorage.setItem(shufflePrefKey.value, JSON.stringify(shuffleEnabled.value))
    nextTick(() => window.scrollTo(0, 0))
  }

  async function handleClearPractice() {
    const resetOk = await showConfirm('确定要重置当前做题进度吗？所有答题记录将被清空，题目顺序将重置。')
    if (!resetOk) return
    blockedSessions.delete(practiceStateKey.value)
    localStorage.removeItem(practiceStateKey.value)
    if (appMode.value === 'specialize') {
      const key = buildSpecializeSessionKey(currentBankFile.value, specializeTypes.value)
      blockedSessions.delete(key)
      localStorage.removeItem(key)
    }
    // 清除当前题库的活跃错题本标记，使下次「添加到错题本」新建一个错题本，
    // 而不是把重做后的错题追加到重置前的旧错题本中。
    quizStore.clearActiveNotebook(currentBankFile.value)
    // 清除上一轮的蒙对标记，避免重置后单题仍显示「已标记为蒙对」而无法重新添加到新错题本。
    quizStore.clearGuessedRightByBank(currentBankFile.value)
    answerSheet.value.clear()
    currentQuestionIndex.value = 0
    shuffleEnabled.value = false
    localStorage.setItem(shufflePrefKey.value, JSON.stringify(false))
    if (appMode.value === 'specialize' && specializeTypes.value.length > 0) {
      shuffledQuestions.value = [...getQuestionsByTypes(specializeTypes.value, questions.value)].sort((a, b) => a.number - b.number)
    } else {
      shuffledQuestions.value = [...questions.value].sort((a, b) => a.number - b.number)
    }
    score.value = 0
    scheduleSessionSave()
    window.scrollTo(0, 0)
  }

  function handleAddToWrongBook() {
    if (appMode.value === 'wrong') {
      handleAddToNewWrongBook()
      return
    }
    let count = 0
    let skippedExisting = 0
    let skippedCorrect = 0
    // 添加到当前活跃/默认错题本（与单题按钮同一个本），避免拆散错题。
    const nb = quizStore.getOrCreateDefaultNotebook(currentBankFile.value)
    const notebookId = nb.id
    // 仅在本错题本内去重（同本内不重复），不再跨错题本全局跳过。
    const existingNumbers = new Set(
      quizStore.getEntriesByNotebook(notebookId).map((e) => e.questionNumber),
    )

    for (const q of shuffledQuestions.value) {
      const entry = answerSheet.value.get(q.number)
      if (entry?.userAnswer !== null && entry?.userAnswer !== undefined) {
        const canAdd = entry.isCorrect === false || entry.isCorrect === null
        if (canAdd) {
          if (existingNumbers.has(q.number)) {
            skippedExisting++
          } else {
            quizStore.addWrongEntryToNotebook(q.number, currentBankFile.value, notebookId)
            existingNumbers.add(q.number)
            count++
          }
        } else if (entry.isCorrect === true) {
          skippedCorrect++
        }
        if (quizStore.isGuessedRight(q.number, currentBankFile.value) && !existingNumbers.has(q.number)) {
          quizStore.addWrongEntryToNotebook(q.number, currentBankFile.value, notebookId)
          existingNumbers.add(q.number)
          count++
        }
      }
    }
    const parts: string[] = []
    if (count > 0) parts.push(`已将 ${count} 道错题添加到错题本「${nb.name}」`)
    if (skippedExisting > 0) parts.push(`${skippedExisting} 道已在错题本中（跳过）`)
    if (skippedCorrect > 0) parts.push(`${skippedCorrect} 道回答正确（无需添加）`)
    if (count === 0 && parts.length === 0) {
      parts.push('没有新的错题需要添加')
    }
    showToast(parts.join('。') + '。')
  }

  function handleAddToNewWrongBook() {
    const bankFile = currentBankFile.value
    const source = quizStore.getActiveNotebook(bankFile)
    if (!source) return
    const wrongNumbers = new Set(shuffledQuestions.value.filter(q => {
      const entry = answerSheet.value.get(q.number)
      return entry?.isCorrect === false ||
        (entry?.subAnswers && [...entry.subAnswers.values()].some(sub => sub.isCorrect === false))
    }).map(q => q.number))
    if (wrongNumbers.size === 0) {
      showToast('本轮还没有再次答错的题目，请先答题后再添加。')
      return
    }

    const baseName = `${source.name} · 再练错题`
    const names = new Set(quizStore.getNotebooksByBank(bankFile).map(nb => nb.name))
    let name = baseName
    for (let suffix = 2; names.has(name); suffix++) name = `${baseName} (${suffix})`
    const notebook = quizStore.createNotebook(name, bankFile)
    for (const number of wrongNumbers) {
      quizStore.addWrongEntryToNotebook(number, bankFile, notebook.id)
    }
    // Creating a notebook activates it; keep the current practice bound to its source.
    quizStore.setActiveNotebook(bankFile, source.id)
    showToast(`已将 ${wrongNumbers.size} 道再次答错的题目添加到新错题本「${name}」。原错题本保持不变，可返回错题本列表开始新一轮练习。`)
  }

  async function handleClearWrong() {
    const clearOk = await showConfirm('确定要清空当前题库的所有错题吗？此操作不可恢复。')
    if (!clearOk) return
    quizStore.clearWrongEntriesByBank(currentBankFile.value)
    quizStore.clearGuessedRightByBank(currentBankFile.value)
    answerSheet.value.clear()
    shuffledQuestions.value = []
    currentQuestionIndex.value = 0
  }

  /** 清空错题模式的答题记录（保留错题本身，只重置答案和进度） */
  async function handleClearWrongAnswers() {
    const resetOk = await showConfirm('确定要清空错题中的所有答题记录吗？题目将保留，仅清空已填答案。')
    if (!resetOk) return
    answerSheet.value.clear()
    currentQuestionIndex.value = 0
    blockedSessions.delete(wrongStateKey.value)
    localStorage.removeItem(wrongStateKey.value)
    window.scrollTo(0, 0)
  }

  async function exportWrongQuestions() {
    if (appMode.value === 'wrong' || appMode.value === 'wrong-manage') {
      quizStore.exportWrongQuestions(questions.value, currentBankFile.value)
      return
    }
    if (appMode.value !== 'practice' && appMode.value !== 'specialize' && appMode.value !== 'exam') {
      quizStore.exportWrongQuestions(questions.value, currentBankFile.value)
      return
    }
    const numbers = collectExportableWrongNumbers()
    const wrongQuestions = questions.value.filter((q) => numbers.has(q.number))
    if (wrongQuestions.length === 0) {
      showToast('当前没有可导出的错题！')
      return
    }
    const bankFile = currentBankFile.value
    const activeId = quizStore.activeNotebookByBank[bankFile]
    const activeNotebook = activeId
      ? quizStore.notebooks.find((nb) => nb.id === activeId && nb.bankFile === bankFile)
      : undefined
    const bankName = allBanks.value.find((b) => b.file === bankFile)?.name
      ?? bankFile.replace(/\.json$/i, '')
    const baseName = activeNotebook?.name || bankName || '错题'
    const fileName = baseName.replace(/[/\\?%*:|"<>]/g, '_') + '_错题.json'
    try {
      const saved = await saveExportBlob(
        fileName,
        new Blob([JSON.stringify(wrongQuestions, null, 2)], { type: 'application/json' }),
      )
      if (saved) showToast(`成功导出 ${wrongQuestions.length} 道错题！`)
    } catch (error) {
      console.error('Wrong question export failed:', error)
      showToast('导出错题失败，请重试')
    }
  }

  // Navigation only changes session state; each presentation owns scrolling.
  function handleJumpTo(index: number) {
    if (!Number.isInteger(index) || index < 0 || index >= shuffledQuestions.value.length) return
    currentQuestionIndex.value = index
    scheduleSessionSave()
  }

  function handlePopState(event: PopStateEvent) {
    if (!event.state?.mode) { appMode.value = 'start'; return }
    if (event.state.mode === 'start') { appMode.value = 'start'; return }
    if (['wrong-manage', 'settings', 'about'].includes(event.state.mode)) {
      appMode.value = event.state.mode
      return
    }
    if (QUIZ_MODES.includes(event.state.mode)) {
      if (event.state.mode === 'specialize' && event.state.specializeTypes) {
        specializeTypes.value = event.state.specializeTypes
      }
      if (event.state.bank && event.state.bank !== currentBankFile.value) {
        currentBankFile.value = event.state.bank
        try { localStorage.setItem(LAST_BANK_KEY, event.state.bank) } catch { /* 忽略 */ }
        loadQuestions(event.state.bank).then(() => handleStartGame(event.state.mode, false))
      } else {
        handleStartGame(event.state.mode, false)
      }
    } else { appMode.value = 'start' }
  }

  onMounted(async () => {
    window.addEventListener('pagehide', flushSessionSave)
    document.addEventListener('visibilitychange', saveWhenHidden)
    window.addEventListener(PUBLIC_BANKS_CHANGED, handlePublicBankChange)
    window.addEventListener(GENERATED_BANKS_CHANGED, handleGeneratedBankChange)
    await quizStore.persistedDataReady
    await refreshBanks()
    window.addEventListener('popstate', handlePopState)
  })

  onUnmounted(() => {
    window.removeEventListener('pagehide', flushSessionSave)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', saveWhenHidden)
    window.removeEventListener(PUBLIC_BANKS_CHANGED, handlePublicBankChange)
    flushSessionSave()
    window.removeEventListener('popstate', handlePopState)
    window.removeEventListener(GENERATED_BANKS_CHANGED, handleGeneratedBankChange)
  })

  // ── 返回 ──
  return {
    // state
    isLoading, isRefreshingBanks, questions, shuffledQuestions, currentQuestionIndex, score, appMode, answerSheet,
    currentBankFile, availableQuestionTypes, specializeTypes,
    shuffleEnabled, shufflePrefKey, wrongDisplayEntryIds, renderError, banks,
    // computed
    totalQuestions, wrongCount, exportableWrongCount, allBanks,
    // actions
    loadQuestions, refreshBanks, handleBankChange, handleBackToHome, handleStartGame, handleStartSpecialize,
    handleAnswerUpdate, handleSubmit, handleCompoundSubmit, handleSubSubmit, handleSubAnswerUpdate, submitExam,
    handleToggleShuffle, handleClearPractice, handleAddToWrongBook, handleClearWrong,
    handleClearWrongAnswers,
    exportWrongQuestions, importWrongQuestions, handleFileImport, handleJumpTo,
    importExternalBank, handleExternalBankFileImport,
    fileInput,
    // notebook management
    showImportDialog, importDialogNewNotebookName, pendingImportQuestions,
    importDialogChoice, importDialogTargetNotebook, canConfirmImport, doConfirmImport,
    confirmImportToNew, confirmImportToExisting, cancelImport,
  }
}
