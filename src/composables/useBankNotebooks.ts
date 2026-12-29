import { computed, type ComputedRef, type Ref } from 'vue'
import type { BankEntry } from './useBankCatalog'
import { useQuizStore } from '../stores/quizStore'

/** Shared wrong-notebook derived state used by desktop and mobile shells. */
export function useBankNotebooks(
  currentBankFile: Ref<string>,
  allBanks: Ref<BankEntry[]> | ComputedRef<BankEntry[]>,
) {
  const quizStore = useQuizStore()

  const currentBankNotebooks = computed(() => quizStore.getNotebooksByBank(currentBankFile.value))
  const notebookEntryCounts = computed(() => {
    const counts: Record<string, number> = {}
    for (const notebook of currentBankNotebooks.value) {
      counts[notebook.id] = quizStore.getEntriesByNotebook(notebook.id).length
    }
    return counts
  })
  const activeNotebookForBank = computed(() => quizStore.getActiveNotebook(currentBankFile.value)?.id)
  const activeNotebookName = computed(() => quizStore.getActiveNotebook(currentBankFile.value)?.name || undefined)
  const currentBankName = computed(() => allBanks.value.find((bank) => bank.file === currentBankFile.value)?.name || currentBankFile.value)
  const currentBankTotalEntryCount = computed(() =>
    Object.values(notebookEntryCounts.value).reduce((sum, count) => sum + count, 0))

  return {
    currentBankNotebooks,
    notebookEntryCounts,
    activeNotebookForBank,
    activeNotebookName,
    currentBankName,
    currentBankTotalEntryCount,
  }
}
