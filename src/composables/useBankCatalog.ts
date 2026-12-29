import { ref, shallowRef, computed, nextTick } from 'vue'
import type { Question } from '../types'
import { bankIssueReport, inspectBank } from '../utils/bankImport'
import { normalizeQuestionBank } from '../utils/questionSchema'
import { showToast, showConfirm } from './useToast'
import { isJsonFile, readImportedText } from '../services/fileService'
import { GENERATED_BANK_PREFIX, listGeneratedBanks, readGeneratedBank } from '../services/generatedBankStorage'
import { listPublicBanks, readPublicBank } from '../services/publicBankStorage'
import { migrateGeneratedBanksToPublic, savePublicBank } from '../services/publicBankWriter'
import { LAST_BANK_KEY } from '../constants/storageKeys'
import { isTauriRuntime } from '../utils/runtimeEnv'

export interface BankEntry {
  name: string
  file: string
  /** 是否为用户从外部导入的题库 */
  imported?: boolean
  /** 桌面端扫描结果：是否允许从当前存储目录删除 JSON 文件 */
  deletable?: boolean
}

/** 所有题库（启动时从 banks.json 动态加载） */
export const banks = ref<BankEntry[]>([])

export interface BankCatalogOptions {
  /** Called after a refresh that changed the active bank or left no bank selected. */
  onBankRefreshed?: () => void
}

export function useBankCatalog(options: BankCatalogOptions = {}) {
  const isLoading = ref(true)
  const isRefreshingBanks = ref(false)
  let refreshPromise: Promise<void> | null = null
  const questions = shallowRef<Question[]>([])
  const currentBankFile = ref('')
  const availableQuestionTypes = ref<string[]>([])

  // ── 导入的外部题库 ──
  const generatedBanks = ref<BankEntry[]>([])
  const allBanks = computed(() => [...banks.value, ...generatedBanks.value])
  /** 缓存已导入的题库内容，以便切换题库时重新加载 */
  const importedCache = new Map<string, Question[]>()

  // ── 题库清单加载 ──
  async function loadBanks() {
    const warnings: string[] = []
    try {
      warnings.push(...await migrateGeneratedBanksToPublic())
    } catch (error) {
      console.error('迁移本地题库失败:', error)
    }
    let discoveredBanks: BankEntry[] | null = null
    try {
      discoveredBanks = await listPublicBanks()
    } catch (error) {
      warnings.push(`无法扫描题库目录：${error instanceof Error ? error.message : String(error)}`)
    }
    const validBanks: BankEntry[] = []
    const invalidBanks: string[] = []
    const freshCache = new Map<string, Question[]>()
    for (const bank of discoveredBanks ?? []) {
      try {
        freshCache.set(bank.file, await readPublicBank(bank.file, bank.name))
        validBanks.push(bank)
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        invalidBanks.push(`${bank.file.split('/').pop()}：${reason}`)
      }
    }
    if (discoveredBanks !== null) {
      for (const file of importedCache.keys()) {
        if (!file.startsWith(GENERATED_BANK_PREFIX)) importedCache.delete(file)
      }
      for (const [file, questions] of freshCache) importedCache.set(file, questions)
      banks.value = validBanks
    }
    try {
      generatedBanks.value = await listGeneratedBanks()
    } catch (e) {
      console.error('load generated banks failed:', e)
      warnings.push('加载应用内题库失败，请重启应用后重试。')
    }
    const preferred = currentBankFile.value || localStorage.getItem(LAST_BANK_KEY)
    currentBankFile.value = allBanks.value.find((bank) => bank.file === preferred)?.file
      ?? allBanks.value[0]?.file ?? ''
    if (currentBankFile.value) localStorage.setItem(LAST_BANK_KEY, currentBankFile.value)
    else localStorage.removeItem(LAST_BANK_KEY)
    if (invalidBanks.length > 0) {
      const details = invalidBanks.slice(0, 4).join('\n')
      const suffix = invalidBanks.length > 4 ? `\n另有 ${invalidBanks.length - 4} 个文件未显示。` : ''
      warnings.push(`发现 ${invalidBanks.length} 个无效题库，已跳过：\n${details}${suffix}`)
    }
    return warnings
  }

  function refreshBanks(): Promise<void> {
    if (refreshPromise) return refreshPromise
    refreshPromise = performBankRefresh().finally(() => { refreshPromise = null })
    return refreshPromise
  }

  async function performBankRefresh() {
    isRefreshingBanks.value = true
    const previousBankFile = currentBankFile.value
    let warnings: string[] = []
    try {
      warnings = await loadBanks()
      if (currentBankFile.value) await loadQuestions(currentBankFile.value, false)
      else {
        questions.value = []
        availableQuestionTypes.value = []
      }
      if (!currentBankFile.value || previousBankFile !== currentBankFile.value) {
        options.onBankRefreshed?.()
      }
    } catch (error) {
      console.error('刷新题库失败:', error)
      warnings.push(`刷新题库失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      isRefreshingBanks.value = false
      isLoading.value = false
    }
    await nextTick()
    if (warnings.length > 0) void showToast(warnings.join('\n\n'))
  }

  // ── 题库加载 ──
  async function loadQuestions(fileName: string = currentBankFile.value, showLoading = true) {
    if (showLoading) isLoading.value = true
    try {
      // 优先从已导入的缓存中加载
      const cached = importedCache.get(fileName)
      if (cached) {
        questions.value = cached
      } else if (fileName.startsWith(GENERATED_BANK_PREFIX)) {
        questions.value = normalizeQuestionBank(await readGeneratedBank(fileName), fileName)
      } else {
        questions.value = await readPublicBank(fileName)
      }
      const types = new Set(questions.value.map((q) => q.type))
      availableQuestionTypes.value = [...types].sort()
      currentBankFile.value = fileName
      importedCache.set(fileName, questions.value)
    } catch (e) {
      questions.value = []
      availableQuestionTypes.value = []
      console.error('加载题目失败:', e)
      showToast(`加载题库失败 (${fileName})，请检查文件是否存在。`)
    } finally {
      if (showLoading) isLoading.value = false
    }
  }

  // ── 从文件导入外部题库 ──
  let importingBank = false
  async function persistImportedBank(content: string, name: string) {
    if (importingBank) return
    importingBank = true
    try {
      const preview = inspectBank(content, name)
      if (preview.issues.length) throw new Error(bankIssueReport(preview))
      const types = Object.entries(preview.types).map(([type, count]) => type + ' ' + count).join('、')
      if (!await showConfirm('导入预览：' + name + '\n' + preview.questions.length + ' 道题 · ' + preview.imageCount + ' 张引用图片\n' + types + '\n图片须已在图库中或内嵌。确认保存？原文件不修改，同名不覆盖。')) return
      await savePublicBank(name.replace(/\.json$/i, '') || 'Imported bank', 'import-' + crypto.randomUUID(), preview.content, [], true, 'import')
    } finally { importingBank = false }
  }

  function handleExternalBankFileImport(event: Event) {
    const input = event.target as HTMLInputElement
    const file = input.files?.[0]
    if (!file) { input.value = ''; return }
    if (!isJsonFile(file)) {
      showToast('请选择一个有效的 JSON 文件')
      input.value = ''
      return
    }
    void readImportedText(file)
      .then((content) => persistImportedBank(content, file.name))
      .catch((error) => {
        console.error('导入题库失败:', error)
        showToast('导入题库失败：' + (error instanceof Error ? error.message : '未知错误'))
      })
      .finally(() => { input.value = '' })
  }

  async function importExternalBank(): Promise<void> {
    if (!isTauriRuntime()) {
      showToast('请使用应用内文件选择器导入 JSON 题库。')
      return
    }
    try {
      const { open } = await import('@tauri-apps/plugin-dialog')
      const { readTextFile } = await import('@tauri-apps/plugin-fs')
      const selected = await open({ multiple: false, filters: [{ name: '题库 JSON', extensions: ['json'] }] })
      if (!selected || Array.isArray(selected)) return
      const content = await readTextFile(selected)
      const fileName = selected.replace(/\\/g, '/').split('/').pop() ?? 'unknown.json'
      await persistImportedBank(content, fileName)
    } catch (error) {
      console.error('导入题库失败:', error)
      showToast('导入题库失败：' + (error instanceof Error ? error.message : '未知错误'))
    }
  }

  async function handleGeneratedBankChange(event: Event) {
    try {
      generatedBanks.value = await listGeneratedBanks()
      const file = (event as CustomEvent<string>).detail
      if (file) {
        importedCache.delete(file)
        await loadQuestions(file, false)
        localStorage.setItem(LAST_BANK_KEY, file)
      } else if (currentBankFile.value.startsWith(GENERATED_BANK_PREFIX) && !generatedBanks.value.some((bank) => bank.file === currentBankFile.value)) {
        const fallback = allBanks.value[0]?.file ?? ''
        currentBankFile.value = fallback
        if (fallback) {
          localStorage.setItem(LAST_BANK_KEY, fallback)
          await loadQuestions(fallback, false)
        } else {
          localStorage.removeItem(LAST_BANK_KEY)
          questions.value = []
          availableQuestionTypes.value = []
          isLoading.value = false
        }
      }
    } catch (error) {
      console.error('刷新本地题库失败:', error)
      showToast('刷新本地题库失败，请重启应用后重试。')
    }
  }

  async function handlePublicBankChange(event: Event) {
    await refreshBanks()
    const file = (event as CustomEvent<string>).detail
    if (file && banks.value.some(bank => bank.file === file)) {
      await loadQuestions(file, false)
      localStorage.setItem(LAST_BANK_KEY, file)
    }
  }

  return {
    banks,
    generatedBanks,
    allBanks,
    isLoading,
    isRefreshingBanks,
    questions,
    availableQuestionTypes,
    currentBankFile,
    importedCache,
    loadBanks,
    refreshBanks,
    performBankRefresh,
    loadQuestions,
    handlePublicBankChange,
    handleGeneratedBankChange,
    persistImportedBank,
    handleExternalBankFileImport,
    importExternalBank,
  }
}
