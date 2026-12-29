<template>
  <div class='settings-card'>
    <div class='card-heading' data-tour="custom-api-panel">
      <div>
        <span class='section-label'>OpenAI 兼容</span>
        <h3>自定义 API 连接</h3>
        <p>支持 <code>/chat/completions</code> 接口的模型服务均可使用。</p>
        <p v-if='provider.preset'>当前使用硅基流动快捷接入。保存下方配置后才会切换到自定义 API，测试不会切换。</p>
      </div>
    </div>
    <div class='form-grid'>
      <label class='field wide-field'>
        <span>API 基础地址</span>
        <input v-model.trim='customConnection.baseUrl' type='url' placeholder='https://api.example.com/v1' />
      </label>
      <div class='field'>
        <label for='provider-model'>模型</label>
        <div class='model-field'>
          <div ref='dropdownRef' class='model-input-wrap'>
            <input
              id='provider-model'
              v-model.trim='customConnection.model'
              type='text'
              placeholder='your-model-name'
              @focus='openDropdown'
              @click='openDropdown'
            />
            <Transition name='model-dropdown'>
              <ul v-if='isDropdownOpen && availableModels.length' class='dropdown-list' role='listbox'>
                <li
                  v-for='id in availableModels'
                  :key='id'
                  role='option'
                  :aria-selected='id === customConnection.model'
                  :class='{ active: id === customConnection.model }'
                  @click='selectModel(id)'
                >{{ id }}</li>
              </ul>
            </Transition>
          </div>
          <button type='button' class='fetch-btn' :disabled='isFetchingModels' @click='fetchModels'>{{ isFetchingModels ? '获取中…' : '获取列表' }}</button>
        </div>
        <small v-if='availableModels.length'>已获取 {{ availableModels.length }} 个模型，点击输入框可选择。</small>
      </div>
      <label class='field'>
        <span>API 密钥</span>
        <div class='secret-input'>
          <input v-model='customConnection.apiKey' class='secret-native-input' :type='apiKeyInputType' :placeholder="isDesktopConfig ? '保存后重启仍可使用' : '仅在当前会话中保存'" autocomplete='new-password' />
          <button type='button' class='eye-btn' :aria-label="showApiKey ? '隐藏密钥' : '显示密钥'" @click='showApiKey = !showApiKey'>
            <svg v-if='showApiKey' viewBox='0 0 24 24' width='18' height='18' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>
              <path d='M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z' />
              <circle cx='12' cy='12' r='3' />
            </svg>
            <svg v-else viewBox='0 0 24 24' width='18' height='18' fill='none' stroke='currentColor' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'>
              <path d='M2 12c3.5-4.5 7-6.5 10-6.5s6.5 2 10 6.5' />
              <path d='M3 3l18 18' />
            </svg>
          </button>
        </div>
        <small>{{ isDesktopConfig ? '点击“保存连接”后，密钥将以明文写入本地配置文件，重启后自动读取。请勿分享该文件。' : '密钥仅保存在当前会话中，不会写入配置文件。' }}</small>
      </label>
    </div>
    <div class='actions'>
      <button class='primary-btn' type='button' :disabled='isSaving || isConfigLoading' @click='saveSettings'>{{ isSaving ? '保存中…' : '保存自定义连接' }}</button>
      <button class='secondary-btn' type='button' :disabled='isTesting' @click='testConnection'>{{ isTesting ? '测试中…' : '测试连接' }}</button>
      <button v-if='customConnection.apiKey || (!provider.preset && provider.apiKey)' class='text-btn danger' type='button' :disabled='isSaving' @click='removeApiKey'>清除密钥</button>
      <button v-if='isDesktopConfig' class='primary-btn' type='button' :disabled='isOpeningConfig' @click='openConfigFile'>{{ isOpeningConfig ? '打开中…' : '打开配置文件' }}</button>
      <button class='secondary-btn' type='button' :disabled='isConfigLoading' @click='reloadConfig'>{{ isConfigLoading ? '读取中…' : '重新读取配置文件' }}</button>
    </div>
    <p v-if='message' class='status' :class='messageType'>{{ message }}</p>
  </div>
</template>

<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { buildChatCompletionsEndpoint, DEFAULT_LLM_BASE_URL, fetchAvailableModels, llmFetch, useLlmSettings } from '../../composables/useLlmSettings'
import { useModelSettingsContext } from './modelSettingsContext'

const {
  provider,
  configBackend,
  isConfigLoading,
  loadLlmProviderSettings,
  saveLlmProviderSettings,
  openLlmConfigFile,
  clearLlmApiKey,
} = useLlmSettings()
const { isSaving, message, messageType, showMessage, clearSiliconMessage, showApiKey } = useModelSettingsContext()

const isTesting = ref(false)
const isOpeningConfig = ref(false)
const isFetchingModels = ref(false)
const availableModels = ref<string[]>([])
const isDropdownOpen = ref(false)
const dropdownRef = ref<HTMLElement | null>(null)
const customConnection = reactive({ baseUrl: DEFAULT_LLM_BASE_URL, model: '', apiKey: '' })

const apiKeyInputType = computed(() => showApiKey.value ? 'text' : 'password')
const isDesktopConfig = computed(() => configBackend.value === 'tauri')

watch(() => [provider.preset, provider.baseUrl, provider.model, provider.apiKey] as const, ([preset, baseUrl, model, apiKey]) => {
  if (!preset) Object.assign(customConnection, { baseUrl, model, apiKey })
}, { immediate: true })

function handleOutsideClick(event: MouseEvent) {
  if (dropdownRef.value && !dropdownRef.value.contains(event.target as Node)) isDropdownOpen.value = false
}

onMounted(() => {
  document.addEventListener('click', handleOutsideClick)
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleOutsideClick)
})

function validateConnection(requireKey = true) {
  if (!customConnection.baseUrl.trim()) return '请输入 API 基础地址。'
  try { new URL(customConnection.baseUrl) } catch { return 'API 基础地址无效。' }
  if (!customConnection.model.trim()) return '请输入模型名称。'
  if (requireKey && !customConnection.apiKey.trim()) return '请输入 API 密钥。'
  return ''
}

async function saveSettings() {
  const error = validateConnection(false)
  if (error) return showMessage(error, 'error')
  isSaving.value = true
  try {
    await saveLlmProviderSettings({ ...customConnection })
    clearSiliconMessage()
    showMessage('自定义连接已保存并启用。', 'success')
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '保存失败。', 'error')
  } finally {
    isSaving.value = false
  }
}

async function reloadConfig() {
  try {
    await loadLlmProviderSettings(true)
    showMessage('已从配置文件位置重新读取配置。', 'success')
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '重新读取配置失败。', 'error')
  }
}

async function openConfigFile() {
  isOpeningConfig.value = true
  try {
    const path = await openLlmConfigFile()
    showMessage('已打开 ' + path + '。请在外部编辑器中保存，然后重新读取配置。', 'success')
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '无法打开桌面端配置文件。', 'error')
  } finally {
    isOpeningConfig.value = false
  }
}

async function removeApiKey() {
  if (provider.preset) {
    customConnection.apiKey = ''
    showApiKey.value = false
    showMessage('自定义表单中的密钥已清除，当前连接不受影响。', 'success')
    return
  }
  isSaving.value = true
  try {
    await clearLlmApiKey()
    showApiKey.value = false
    const text = isDesktopConfig.value ? '本地配置文件中的 API 密钥已清除。' : '当前会话的 API 密钥已清除。'
    customConnection.apiKey = ''
    showMessage(text, 'success')
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '清除密钥失败。', 'error')
  } finally {
    isSaving.value = false
  }
}

function selectModel(id: string) {
  customConnection.model = id
  isDropdownOpen.value = false
}

function openDropdown() {
  if (availableModels.value.length) isDropdownOpen.value = true
}

async function fetchModels() {
  if (!customConnection.baseUrl.trim()) return showMessage('请先输入 API 基础地址。', 'error')
  try { new URL(customConnection.baseUrl) } catch { return showMessage('API 基础地址无效。', 'error') }
  isFetchingModels.value = true
  try {
    availableModels.value = await fetchAvailableModels(customConnection.baseUrl, customConnection.apiKey.trim())
    isDropdownOpen.value = true
    showMessage(`已获取 ${availableModels.value.length} 个模型，点击输入框可选择。`, 'success')
  } catch (error) {
    const raw = error instanceof Error ? error.message : String(error)
    const localHint = /failed to fetch|fetch failed|networkerror|error sending request|client error \(connect\)|tcp connect error|connection refused|网络|跨域|cors/i.test(raw)
      ? isDesktopConfig.value
        ? '请确认本地网关已启动、地址和端口正确。'
        : '请确认本地网关已启动、地址和端口正确，并允许网页跨域访问（CORS）。'
      : ''
    showMessage(`${raw}${localHint ? ` ${localHint}` : ''}`, 'error')
  } finally {
    isFetchingModels.value = false
  }
}

async function testConnection() {
  const error = validateConnection(true)
  if (error) return showMessage(error, 'error')
  const { baseUrl, apiKey, model } = customConnection
  isTesting.value = true
  message.value = ''
  const controller = new AbortController()
  const timeout = window.setTimeout(() => controller.abort(), Math.min(provider.timeoutMs, 30000))
  try {
    const response = await llmFetch(buildChatCompletionsEndpoint(baseUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey.trim() },
      body: JSON.stringify({ model, messages: [{ role: 'user', content: 'Reply with OK only.' }], temperature: 0, max_tokens: 8 }),
      signal: controller.signal,
    })
    const body = await response.json().catch(() => null) as { error?: { message?: string } } | null
    if (!response.ok) throw new Error(body?.error?.message || '连接失败（HTTP ' + response.status + '）。')
    showMessage('连接成功。', 'success')
  } catch (error) {
    showMessage(controller.signal.aborted ? '连接测试超时。' : error instanceof Error ? error.message : '连接失败。', 'error')
  } finally {
    window.clearTimeout(timeout)
    isTesting.value = false
  }
}
</script>

<style scoped>
.secret-input { display: flex; align-items: stretch; }
.secret-input input { border-radius: 8px 0 0 8px; }
.eye-btn { flex: 0 0 auto; display: flex; align-items: center; justify-content: center; width: 42px; border: 1px solid var(--color-border-btn-mode); border-left: 0; border-radius: 0 8px 8px 0; padding: 0; background: var(--color-bg-btn-secondary); color: var(--color-text-btn-secondary); cursor: pointer; }
.eye-btn:hover { color: var(--color-accent); }
.model-field { display: flex; align-items: stretch; gap: 8px; }
.model-input-wrap { position: relative; flex: 1 1 auto; min-width: 0; }
.model-input-wrap input { width: 100%; }
.fetch-btn { flex: 0 0 auto; min-height: 38px; border: 1px solid var(--color-border-btn-mode); border-radius: 8px; padding: 0 14px; background: var(--color-bg-btn-secondary); color: var(--color-text-btn-secondary); font: inherit; font-size: .82rem; font-weight: 600; cursor: pointer; white-space: nowrap; }
.fetch-btn:hover { border-color: var(--color-accent); color: var(--color-accent); }
.fetch-btn:disabled, .eye-btn:disabled { opacity: .55; cursor: wait; }
.dropdown-list { position: absolute; top: calc(100% + 4px); left: 0; right: 0; z-index: 20; margin: 0; padding: 6px; max-height: 240px; overflow-y: auto; list-style: none; border: 1px solid var(--color-border-divider); border-radius: 8px; background: var(--color-bg-surface); box-shadow: 0 8px 24px rgba(0, 0, 0, .14); }
.model-dropdown-enter-active, .model-dropdown-leave-active { transition: opacity 160ms ease, transform 160ms ease; transform-origin: top center; }
.model-dropdown-enter-from, .model-dropdown-leave-to { opacity: 0; transform: translateY(-6px) scale(.98); }
.model-dropdown-leave-active { pointer-events: none; }
@media (prefers-reduced-motion: reduce) {
  .model-dropdown-enter-active, .model-dropdown-leave-active { transition: none; }
}
.dropdown-list li { padding: 8px 10px; border-radius: 6px; font-size: .84rem; font-weight: 400; color: var(--color-text-input); cursor: pointer; overflow-wrap: anywhere; }
.dropdown-list li:hover { background: var(--color-bg-surface-hover); }
.dropdown-list li.active { background: rgba(66, 133, 244, .14); color: var(--color-accent); font-weight: 600; }
</style>
