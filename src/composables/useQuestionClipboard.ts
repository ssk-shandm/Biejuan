import { computed, onBeforeUnmount, ref, watch } from 'vue'
import type { AppMode, Question } from '../types'
import { copyTextToClipboard, formatQuestionForClipboard } from '../utils/questionClipboard'

export interface QuestionClipboardContext {
  question: Question
  questionNumber: number
  bankFile?: string
  appMode?: AppMode
}

export function useQuestionClipboard(readContext: () => QuestionClipboardContext) {
  const copyState = ref<'idle' | 'copying' | 'success' | 'error'>('idle')
  const isCopying = computed(() => copyState.value === 'copying')
  const copyLabel = computed(() => ({
    idle: '复制题目',
    copying: '复制中…',
    success: '已复制',
    error: '复制失败，重试',
  }[copyState.value]))
  let copyResetTimer: ReturnType<typeof setTimeout> | undefined
  let copyRequestId = 0

  function resetCopyFeedback() {
    clearTimeout(copyResetTimer)
    copyResetTimer = undefined
    copyRequestId++
    copyState.value = 'idle'
  }

  watch(
    () => {
      const context = readContext()
      return [context.question, context.question.number, context.questionNumber, context.bankFile, context.appMode]
    },
    resetCopyFeedback,
    { flush: 'sync' },
  )
  onBeforeUnmount(resetCopyFeedback)

  async function handleCopyQuestion() {
    if (isCopying.value) return
    clearTimeout(copyResetTimer)
    const requestId = ++copyRequestId
    copyState.value = 'copying'
    let outcome: 'success' | 'error'
    try {
      await copyTextToClipboard(formatQuestionForClipboard(readContext().question))
      outcome = 'success'
    } catch {
      outcome = 'error'
    }
    // Ignore a pending copy result after navigation or unmount.
    if (requestId !== copyRequestId) return
    copyState.value = outcome
    copyResetTimer = setTimeout(resetCopyFeedback, outcome === 'success' ? 2000 : 3000)
  }

  return {
    copyState,
    isCopying,
    copyLabel,
    handleCopyQuestion,
    resetCopyFeedback,
  }
}
