<template>
  <div class="wrong-question-controls" v-if="isInPracticeMode || isInWrongMode">
    <button
      type="button"
      class="wrong-btn copy-question-btn"
      :class="`copy-question-btn--${copyState}`"
      :disabled="isCopying"
      :aria-label="copyState === 'idle' ? '复制题目和选项' : copyLabel"
      :aria-busy="isCopying"
      @click="handleCopyQuestion"
    >
      <svg v-if="copyState !== 'idle'" class="copy-question-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path v-if="copyState === 'success'" class="copy-checkmark" d="m5 12 4 4L19 6" />
        <template v-else-if="copyState === 'error'">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8v4m0 4h.01" />
        </template>
        <path v-else-if="isCopying" d="M21 12a9 9 0 1 1-9-9" />
      </svg>
      <span aria-live="polite" aria-atomic="true">{{ copyLabel }}</span>
    </button>
    <button v-if="isInPracticeMode && !isWrongQuestion && !isGuessedRight" @click="addToWrong" class="wrong-btn add">
      添加到错题
    </button>
    <button v-if="isInPracticeMode && isCorrect && !isGuessedRight" @click="addGuessed" class="wrong-btn guessed">
      蒙对的，加入错题
    </button>
    <span v-if="isInPracticeMode && isGuessedRight" class="wrong-label guessed-label">
      已标记为蒙对
      <button @click="cancelGuessed" class="wrong-btn cancel-guessed">取消</button>
    </span>
    <span v-else-if="isInPracticeMode && isWrongQuestion" class="wrong-label">已在错题本</span>

    <button v-if="isInWrongMode" @click="removeFromWrong" class="wrong-btn remove">
      移出错题（放弃）
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { AppMode, Question } from '../../types'
import { useQuizStore } from '../../stores/quizStore'
import { useQuestionClipboard } from '../../composables/useQuestionClipboard'

const props = withDefaults(
  defineProps<{
    question: Question
    questionNumber: number
    appMode: AppMode
    isCorrect?: boolean
    bankFile?: string
    wrongEntryId?: number
  }>(),
  {
    isCorrect: false,
    bankFile: '',
    wrongEntryId: 0,
  },
)

const quizStore = useQuizStore()
const { copyState, isCopying, copyLabel, handleCopyQuestion } = useQuestionClipboard(() => ({
  question: props.question,
  questionNumber: props.questionNumber,
  bankFile: props.bankFile,
  appMode: props.appMode,
}))

const isInPracticeMode = computed(() => ['practice', 'specialize'].includes(props.appMode))
const isInWrongMode = computed(() => props.appMode === 'wrong')
const isWrongQuestion = computed(() =>
  props.bankFile ? quizStore.containsWrongEntry(props.question.number, props.bankFile) : false,
)

const isGuessedRight = computed(() =>
  props.bankFile ? quizStore.isGuessedRight(props.question.number, props.bankFile) : false,
)

function addToWrong() {
  if (props.bankFile && !quizStore.containsWrongEntry(props.question.number, props.bankFile)) {
    quizStore.addWrongEntry(props.question.number, props.bankFile)
  }
}

function addGuessed() {
  if (props.bankFile) {
    // 同时标记为蒙对 + 加入错题本（确保错题本里有记录，去重）
    quizStore.addGuessedRight(props.question.number, props.bankFile)
    if (!quizStore.containsWrongEntry(props.question.number, props.bankFile)) {
      quizStore.addWrongEntry(props.question.number, props.bankFile)
    }
  }
}

function cancelGuessed() {
  if (props.bankFile) {
    quizStore.removeGuessedRight(props.question.number, props.bankFile)
    // 按 entryId 精确移除；没有 entryId 则删除最新的
    if (props.wrongEntryId) {
      quizStore.removeWrongEntry(props.wrongEntryId)
    } else {
      const entries = quizStore.getWrongEntriesByBank(props.bankFile)
      const match = [...entries].reverse().find((e) => e.questionNumber === props.question.number)
      if (match) {
        quizStore.removeWrongEntry(match.id)
      }
    }
  }
}

function removeFromWrong() {
  if (props.bankFile) {
    // 按 entryId 精确删除；没有 entryId 则删除最新的匹配记录
    if (props.wrongEntryId) {
      quizStore.removeWrongEntry(props.wrongEntryId)
    } else {
      const entries = quizStore.getWrongEntriesByBank(props.bankFile)
      const match = [...entries].reverse().find((e) => e.questionNumber === props.question.number)
      if (match) {
        quizStore.removeWrongEntry(match.id)
      }
    }
    quizStore.removeGuessedRight(props.question.number, props.bankFile)
  }
}
</script>

<style scoped>
.copy-question-btn {
  flex: 0 0 auto;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-width: calc(3.6rem + 32px);
  background-color: var(--color-bg-btn-secondary);
  color: var(--color-text-btn-secondary);
  transition: background-color 0.2s, color 0.2s, transform 0.15s;
}
.copy-question-btn:hover {
  background-color: var(--color-bg-btn-secondary-hover);
}
.copy-question-btn:disabled {
  cursor: wait;
  opacity: 0.65;
}
.copy-question-btn:active:not(:disabled) {
  transform: scale(0.96);
}
.copy-question-btn:focus-visible {
  outline: 2px solid var(--color-primary);
  outline-offset: 3px;
}
.copy-question-btn--success,
.copy-question-btn--success:hover {
  background-color: var(--color-bg-btn-success);
  color: var(--color-text-btn-success);
  animation: copy-confirm 0.3s ease-out;
}
.copy-question-btn--error,
.copy-question-btn--error:hover {
  background-color: var(--color-bg-btn-danger);
  color: var(--color-text-btn-danger);
}
.copy-question-icon {
  width: 16px;
  height: 16px;
  flex: 0 0 auto;
}
.copy-question-btn--copying .copy-question-icon {
  animation: copy-spin 0.8s linear infinite;
}
.copy-checkmark {
  stroke-dasharray: 24;
  stroke-dashoffset: 0;
  animation: copy-check 0.25s ease-out;
}
@keyframes copy-confirm {
  0%, 100% { transform: scale(1); }
  50% { transform: scale(1.05); }
}
@keyframes copy-check {
  from { stroke-dashoffset: 24; }
  to { stroke-dashoffset: 0; }
}
@keyframes copy-spin {
  to { transform: rotate(360deg); }
}
@media (prefers-reduced-motion: reduce) {
  .copy-question-btn,
  .copy-question-icon,
  .copy-checkmark {
    animation: none !important;
    transition: none !important;
  }
  .copy-question-btn:active:not(:disabled) {
    transform: none;
  }
}
.wrong-question-controls {
  margin-top: 20px;
  padding-top: 15px;
  border-top: 1px solid var(--color-border-divider);
  display: flex;
  justify-content: flex-end;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}
.wrong-btn {
  padding: 8px 16px;
  font-size: 0.9rem;
  font-weight: 600;
  border: none;
  border-radius: 6px;
  cursor: pointer;
}
.wrong-btn.add {
  background-color: var(--color-bg-btn-warning);
  color: var(--color-text-btn-warning);
}
.wrong-btn.add:hover {
  background-color: var(--color-bg-btn-warning-hover);
}
.wrong-btn.remove {
  background-color: var(--color-bg-btn-danger);
  color: var(--color-text-btn-danger);
}
.wrong-btn.remove:hover {
  background-color: var(--color-bg-btn-danger-hover);
}
.wrong-btn.guessed {
  background-color: #ff9800;
  color: #fff;
}
.wrong-btn.guessed:hover {
  background-color: #f57c00;
}
.wrong-btn.cancel-guessed {
  background-color: transparent;
  color: #ff9800;
  border: 1px solid #ff9800;
  padding: 2px 8px;
  font-size: 0.8rem;
  margin-left: 6px;
}
.wrong-btn.cancel-guessed:hover {
  background-color: #fff3e0;
}
.wrong-label {
  font-size: 0.9rem;
  color: var(--color-text-secondary);
  font-weight: 600;
  display: flex;
  align-items: center;
}
.wrong-label.guessed-label {
  color: #ff9800;
}
</style>
