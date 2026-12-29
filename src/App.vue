<template>
  <Transition name="page-fade" mode="out-in">
    <LoadingView v-if="isLoading" key="loading" />
    <AppScreenHost
      v-else
      :app-mode="appMode"
      :all-banks="allBanks"
      :is-refreshing-banks="isRefreshingBanks"
      :current-bank-file="currentBankFile"
      :available-question-types="availableQuestionTypes"
      :current-bank-notebooks="currentBankNotebooks"
      :active-notebook-for-bank="activeNotebookForBank"
      :current-bank-name="currentBankName"
      :wrong-count="wrongCount"
      :exportable-wrong-count="exportableWrongCount"
      :notebook-entry-counts="notebookEntryCounts"
      :render-error="renderError"
      :shuffled-questions="shuffledQuestions"
      :answer-sheet="answerSheet"
      :current-question-index="currentQuestionIndex"
      :total-questions="totalQuestions"
      :score="score"
      :wrong-display-entry-ids="wrongDisplayEntryIds"
      :shuffle-enabled="shuffleEnabled"
      :active-notebook-name="activeNotebookName"
      @start="handleStartGame"
      @start-specialize="handleStartSpecialize"
      @change-bank="handleBankChange"
      @back-home="handleBackToHome"
      @back-settings="handleBackToSettings"
      @refresh-banks="refreshBanks"
      @import-wrong="importWrongQuestions"
      @export-wrong="exportWrongQuestions"
      @set-active-notebook="(id: string) => quizStore.setActiveNotebook(currentBankFile, id)"
      @start-practice="(id: string) => { quizStore.setActiveNotebook(currentBankFile, id); handleStartGame('wrong'); }"
      @delete-notebook="deleteNotebookById"
      @rename-notebook="(id: string, name: string) => quizStore.renameNotebook(id, name)"
      @reset-error="() => { renderError = ''; appMode = 'start' }"
      @jump-to="handleJumpTo"
      @clear-wrong="handleClearWrong"
      @clear-practice="handleClearPractice"
      @toggle-shuffle="handleToggleShuffle"
      @add-to-wrong-book="handleAddToWrongBook"
      @clear-wrong-answers="handleClearWrongAnswers"
      @answer-update="(answer, question) => handleAnswerUpdate(answer, question)"
      @submit="handleSubmit"
      @compound-submit="handleCompoundSubmit"
      @sub-submit="handleSubSubmit"
      @sub-answer-update="handleSubAnswerUpdate"
      @submit-exam="submitExam"
      @start-tour="startTour"
      :settings-section="tourSettingsSection"
    />
  </Transition>

  <!-- 新手教程：聚光灯高亮讲解 -->
  <NewcomerTour :active="tourActive" :steps="tourSteps" :layout="tourLayout" @finish="finishTour" />

  <template v-if="appMode === 'start' || appMode === 'wrong-manage'">
    <input ref="fileInput" type="file" accept=".json" style="display:none" @change="handleFileImport" />
    <div v-if="showImportDialog" class="import-dialog-overlay" @click.self="doConfirmImport">
      <div class="import-dialog">
        <h3>导入错题</h3>
        <p>发现 {{ pendingImportQuestions?.length || 0 }} 道错题，请选择导入方式：</p>
        <div class="import-option">
          <label><input v-model="importDialogChoice" type="radio" value="new" /> 新建错题本：</label>
          <input v-if="importDialogChoice === 'new'" v-model="importDialogNewNotebookName" type="text" class="import-nb-name" placeholder="请输入错题本名称" />
        </div>
        <div class="import-option">
          <label><input v-model="importDialogChoice" type="radio" value="existing" /> 导入到已有错题本：</label>
          <select v-if="importDialogChoice === 'existing'" v-model="importDialogTargetNotebook" class="import-nb-select">
            <option v-for="nb in currentBankNotebooks" :key="nb.id" :value="nb.id">{{ nb.name }} ({{ notebookEntryCounts[nb.id] || 0 }} 题)</option>
          </select>
          <span v-if="importDialogChoice === 'existing' && currentBankNotebooks.length === 0" class="no-notebook-hint">当前题库还没有错题本，请先新建一个。</span>
        </div>
        <div class="import-dialog-actions">
          <button class="toolbar-btn cancel" type="button" @click="cancelImport">取消</button>
          <button class="toolbar-btn import" type="button" :disabled="!canConfirmImport" @click="doConfirmImport">确认导入</button>
        </div>
      </div>
    </div>
  </template>
  <ToastContainer />
  <UpdateDialog />
</template>
<script setup lang="ts">
import { onErrorCaptured, onMounted, ref, computed } from 'vue'
import AppScreenHost from './components/shared/AppScreenHost.vue'
import NewcomerTour from './components/NewcomerTour.vue'
import ToastContainer from './components/ToastContainer.vue'
import UpdateDialog from './components/UpdateDialog.vue'
import LoadingView from './components/shared/LoadingView.vue'
import { useQuiz } from './composables/useQuiz'
import { useQuizStore } from './stores/quizStore'
import { useWrongNotebookActions } from './composables/useWrongNotebookActions'
import { useBankNotebooks } from './composables/useBankNotebooks'
import { useVersion } from './composables/useVersion'
import { useUpdatePreferences } from './composables/useUpdatePreferences'
import { useTourState } from './composables/useTourState'
import { buildTourSteps } from './composables/useNewcomerTour'
import { usePlatform } from './composables/usePlatform'
import { DEFAULT_LLM_BASE_URL, useLlmSettings } from './composables/useLlmSettings'
import { prefetchNativeSiliconFlowPrice } from './services/siliconFlow'

const { checkUpdate } = useVersion()
const { autoCheckUpdates } = useUpdatePreferences()
onMounted(() => {
  if (autoCheckUpdates.value) {
    void checkUpdate()
  }
})

// ── 新手教程 ──
const { tourDone, markTourDone } = useTourState()
const { isDesktopTauri } = usePlatform()
const { provider: llmProvider, loadLlmProviderSettings } = useLlmSettings()
const tourActive = ref(false)
const tourSettingsSection = ref<string | undefined>(undefined)

const modelReady = computed(() => Boolean(
  llmProvider.baseUrl.trim()
  && llmProvider.baseUrl !== DEFAULT_LLM_BASE_URL
  && llmProvider.model.trim()
  && llmProvider.apiKey.trim(),
))

// 桌面端与移动端的设置界面结构不同，教程步骤需按布局裁剪
const tourLayout = computed<'desktop' | 'mobile'>(() => (isDesktopTauri.value || window.innerWidth >= 768 ? 'desktop' : 'mobile'))

// 脚本初始化后才能引用 appMode / handleBackToHome，故在下方 useQuiz 之后再赋值
let tourSteps: ReturnType<typeof buildTourSteps> = []

const q = useQuiz()
const quizStore = useQuizStore()

// destructure everything used in template
const {
  isLoading, appMode, currentBankFile, availableQuestionTypes, renderError, questions,
  shuffledQuestions, answerSheet, currentQuestionIndex, totalQuestions, score,
  wrongCount, exportableWrongCount, wrongDisplayEntryIds, fileInput, shuffleEnabled,
  handleStartGame, handleStartSpecialize, handleBankChange, handleBackToHome,
  handleAnswerUpdate, handleSubmit, handleCompoundSubmit, handleSubSubmit, handleSubAnswerUpdate,
  handleToggleShuffle, handleClearPractice, handleAddToWrongBook, handleClearWrong,
  handleJumpTo, submitExam, exportWrongQuestions, importWrongQuestions, handleFileImport,
  allBanks, refreshBanks, isRefreshingBanks,
  showImportDialog, importDialogNewNotebookName, pendingImportQuestions,
  importDialogChoice, importDialogTargetNotebook, canConfirmImport, doConfirmImport, cancelImport,
  handleClearWrongAnswers,
} = q

// ── 新手教程：步骤与生命周期 ──
tourSteps = buildTourSteps({
  goHome: () => handleBackToHome(),
  openSettings: (section) => {
    tourSettingsSection.value = section
    appMode.value = 'settings'
  },
  modelReady: modelReady.value,
})

async function startTour() {
  // 每次开始都回到首页，保证第一步从固定位置开始
  handleBackToHome()
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  tourActive.value = true
}

function finishTour() {
  tourActive.value = false
  markTourDone()
  tourSettingsSection.value = undefined
}

// 安装版首次启动自动播放；Web 版不打扰，用户可手动到设置里看
onMounted(async () => {
  await loadLlmProviderSettings().catch(() => { /* 读取失败按未配置处理 */ })
  if (llmProvider.preset === 'siliconflow-guided') void prefetchNativeSiliconFlowPrice(llmProvider.model)
  if (tourDone.value || !isDesktopTauri.value) return
  // 等首页渲染完成再开始，否则锚点还查不到
  setTimeout(() => { void startTour() }, 600)
})


function handleBackToSettings() {
  if (window.history.state?.mode === 'about') {
    window.history.back()
  } else {
    appMode.value = 'settings'
  }
}

// ── 错题本派生状态与共享导入对话框 ──
const {
  currentBankNotebooks, notebookEntryCounts, activeNotebookForBank,
  activeNotebookName, currentBankName,
} = useBankNotebooks(currentBankFile, allBanks)

const { deleteNotebookById } = useWrongNotebookActions(questions)

onErrorCaptured((err) => { console.error('[渲染错误]', err, err?.stack); renderError.value = String(err) + (err?.stack ? '\n' + err.stack : ''); return false })
</script>

<style scoped>
.quiz-container-loading { background-color:var(--color-bg-container); border-radius:12px; box-shadow:var(--color-shadow-container); border:1px solid var(--color-border-container); padding:40px 30px; box-sizing:border-box; width:90%; max-width:500px; margin:auto; color:var(--color-text-primary); display:flex; flex-direction:column; align-items:center; justify-content:center }
.quiz-container-start { background-color:var(--color-bg-container); border-radius:12px; box-shadow:var(--color-shadow-container); border:1px solid var(--color-border-container); padding:40px 30px; width:90%; max-width:500px; margin:auto }

/* 导入对话框 */
.import-dialog-overlay {
  position: fixed; inset: 0;
  background: rgba(0,0,0,0.5); display: flex; align-items: center; justify-content: center;
  z-index: 1000;
}
.import-dialog {
  background: var(--color-bg-container); border-radius: 12px; padding: 24px;
  max-width: 420px; width: 90%; box-shadow: 0 4px 20px rgba(0,0,0,0.3);
  /* Ensure it's vertically centered */
  margin: auto;
}
.import-dialog h3 { margin: 0 0 12px; font-size: 1.1rem; }
.import-dialog p { margin: 0 0 16px; font-size: 0.9rem; color: var(--color-text-muted); }
.import-option { margin-bottom: 12px; }
.import-option label { font-size: 0.9rem; cursor: pointer; }
.import-nb-name, .import-nb-select { margin-top: 6px; width: 100%; padding: 8px; font-size: 0.9rem; border: 1px solid var(--color-border-input); border-radius: 6px; box-sizing: border-box; }
.import-dialog-actions { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
.toolbar-btn.cancel { background: var(--color-bg-input-disabled); color: var(--color-text-muted); padding: 6px 14px; font-size: 0.82rem; border: none; border-radius: 5px; cursor: pointer; }
.no-notebook-hint { font-size: 0.8rem; color: var(--color-text-muted); margin-top: 4px; display: block; }
:global(body) { background-color:var(--color-bg-page); color:var(--color-text-primary); margin:0; padding:0; font-family:'Helvetica Neue',Helvetica,'PingFang SC','Hiragino Sans GB','Microsoft YaHei',Arial,sans-serif; transition:background-color .3s,color .3s }
:global(#app) { min-height:100vh; display:flex; align-items:center; justify-content:center }
@media (max-width:768px) {
  .quiz-container-loading, .quiz-container-start { width:100%; padding:24px 16px }
}
</style>

<style>
/* 页面切换动画（需全局作用域） */
.page-fade-enter-active,
.page-fade-leave-active {
  transition: opacity 0.2s ease, transform 0.2s ease;
}
.page-fade-enter-from {
  opacity: 0;
  transform: translateY(12px);
}
.page-fade-leave-to {
  opacity: 0;
  transform: translateY(-12px);
}
</style>
