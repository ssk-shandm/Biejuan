import { computed, ref, type Ref } from 'vue'
import type { Question } from '../types'
import { normalizeQuestionBank } from '../utils/questionSchema'
import { useQuizStore } from '../stores/quizStore'
import { showToast } from './useToast'
import { isJsonFile, readImportedText } from '../services/fileService'
import { isTauriRuntime } from '../utils/runtimeEnv'

export function useWrongImportDialog(currentBankFile: Ref<string>) {
  const quizStore = useQuizStore()

  // ── 导入错题 ──
  const fileInput = ref<HTMLInputElement | null>(null)
  /** 待导入的错题文件内容缓存（processed file） */
  const pendingImportQuestions = ref<Question[] | null>(null)
  const showImportDialog = ref(false)
  const importDialogNewNotebookName = ref('')
  const importDialogChoice = ref<'new' | 'existing'>('new')
  const importDialogTargetNotebook = ref('')

  const canConfirmImport = computed(() => {
    if (!pendingImportQuestions.value) return false
    if (importDialogChoice.value === 'new') {
      return importDialogNewNotebookName.value.trim().length > 0
    }
    return importDialogTargetNotebook.value.length > 0
  })

  function importWrongQuestions() {
    if (isTauriRuntime()) {
      void importWrongQuestionsFromNativePicker()
      return
    }
    fileInput.value?.click()
  }

  async function importWrongQuestionsFromNativePicker() {
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const { readTextFile } = await import('@tauri-apps/plugin-fs')
      const selected = await open({ multiple: false, filters: [{ name: '错题 JSON', extensions: ['json'] }] })
      if (!selected || Array.isArray(selected)) return
      const content = await readTextFile(selected)
      const fileName = selected.replace(/\\/g, '/').split('/').pop() ?? 'wrong-questions.json'
      prepareWrongQuestionImport(content, fileName)
    } catch (error) {
      console.error('导入错题失败:', error)
      showToast('导入错题失败：' + (error instanceof Error ? error.message : '未知错误'))
    }
  }

  function prepareWrongQuestionImport(content: string, fileName: string) {
    try {
      const parsed = normalizeQuestionBank(JSON.parse(content), fileName)
      pendingImportQuestions.value = parsed
      importDialogNewNotebookName.value = fileName.replace(/\.json$/i, '')
      showImportDialog.value = true
    } catch (err) {
      console.error('导入失败:', err)
      showToast('导入失败，文件格式可能不正确。')
    }
  }

  async function handleFileImport(event: Event) {
    const inp = event.target as HTMLInputElement
    const file = inp.files?.[0]
    if (!file) { inp.value = ''; return }
    if (!isJsonFile(file)) {
      showToast('请选择一个有效的 JSON 文件')
      inp.value = ''
      return
    }
    try {
      prepareWrongQuestionImport(await readImportedText(file), file.name)
    } finally {
      inp.value = ''
    }
  }

  function confirmImportToNew() {
    const qs = pendingImportQuestions.value
    if (!qs || qs.length === 0) return
    const name = importDialogNewNotebookName.value.trim() || '导入错题 ' + new Date().toLocaleDateString()
    quizStore.importToNewNotebook(name, currentBankFile.value, qs)
    pendingImportQuestions.value = null
    showImportDialog.value = false
    importDialogNewNotebookName.value = ''
    showToast(`成功导入 ${qs.length} 道错题到新错题本「${name}」！`)
  }

  function confirmImportToExisting(notebookId: string) {
    const qs = pendingImportQuestions.value
    if (!qs || qs.length === 0) return
    quizStore.importToNotebook(notebookId, currentBankFile.value, qs)
    const nb = quizStore.notebooks.find((n) => n.id === notebookId)
    pendingImportQuestions.value = null
    showImportDialog.value = false
    showToast(`成功导入 ${qs.length} 道错题到「${nb?.name || notebookId}」！`)
  }

  function doConfirmImport() {
    if (!canConfirmImport.value) { cancelImport(); return }
    if (importDialogChoice.value === 'new') {
      confirmImportToNew()
    } else {
      confirmImportToExisting(importDialogTargetNotebook.value)
    }
    importDialogChoice.value = 'new'
    importDialogTargetNotebook.value = ''
  }

  function cancelImport() {
    pendingImportQuestions.value = null
    showImportDialog.value = false
    importDialogNewNotebookName.value = ''
  }

  return {
    fileInput,
    pendingImportQuestions,
    showImportDialog,
    importDialogNewNotebookName,
    importDialogChoice,
    importDialogTargetNotebook,
    canConfirmImport,
    importWrongQuestions,
    handleFileImport,
    prepareWrongQuestionImport,
    confirmImportToNew,
    confirmImportToExisting,
    doConfirmImport,
    cancelImport,
  }
}
