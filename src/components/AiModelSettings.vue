<template>
  <section class='model-settings'>
    <div class='settings-card intro-card'>
      <div>
        <span class='section-label'>模型连接</span>
        <h3>AI 模型设置</h3>
        <p>可使用硅基流动快捷接入，也可配置其他兼容服务。</p>
      </div>
    </div>

    <div class='settings-card'>
      <div class='card-heading' data-tour="ai-model-panel">
        <div>
          <h3>硅基流动快捷接入</h3>
          <p>检查 API Key 后，应用会查询官网价格，自动预选账号可用且输入、输出均免费的候选模型。确认并保存即可接入，无需手填接口地址或模型 ID。</p>
          <p v-if='provider.preset && provider.apiKey'>当前模型：{{ provider.model }}。转换前会自动复查模型是否可用及仍为免费。</p>
        </div>
      </div>
      <div class='silicon-guide'>
        <p class='silicon-requirements'>使用前需注册硅基流动中国站账号并完成实名认证。<a :href='SILICONFLOW_API_KEYS_URL' @click.prevent='openSiliconFlowApiKeys'>打开官方 API 密钥页</a>，创建密钥后复制并粘贴到下方。</p>
        <form class='field' @submit.prevent='checkSiliconFlow'>
          <label for='siliconflow-key'>硅基流动 API Key</label>
          <input id='siliconflow-key' v-model.trim='siliconKey' class='secret-native-input' type='password' autocomplete='new-password' spellcheck='false' :disabled='isCheckingSilicon' :placeholder="provider.preset && provider.apiKey ? '留空使用已保存的硅基流动密钥' : '粘贴官网复制的密钥'" @input='clearSiliconCandidates' />
          <div class='actions guide-actions'><button class='secondary-btn' type='submit' :disabled='isCheckingSilicon || isSaving'>{{ isCheckingSilicon ? '正在检查…' : '检查密钥并匹配免费模型' }}</button></div>
          <small>仅查询模型列表和官网价格，不调用模型，也不发送题库。</small>
        </form>
        <div v-if='siliconCandidates.length' class='field'>
          <label for='siliconflow-model'>已核实免费的候选模型</label>
          <select id='siliconflow-model' v-model='siliconModel' :disabled='isSaving'>
            <option v-for='item in siliconCandidates' :key='item.id' :value='item.id'>{{ item.label }}</option>
          </select>
          <small>转换前会再次检查官网价格；应用不会自动切换模型。</small>
          <div class='actions guide-actions'>
            <button class='primary-btn' type='button' :disabled='isSaving || isConfigLoading' @click='saveSiliconFlow'>{{ isSaving ? '保存中…' : '保存并使用此连接' }}</button>
          </div>
        </div>
        <small>{{ isDesktopConfig ? '保存后密钥会以明文写入本机配置，请勿分享配置文件。' : '密钥仅保留在当前浏览器会话。' }}</small>
        <div v-if='provider.preset && provider.apiKey' class='actions guide-actions'>
          <button class='text-btn danger' type='button' :disabled='isSaving || isCheckingSilicon' @click='removeApiKey(true)'>清除密钥</button>
        </div>
      </div>
      <p v-if='siliconMessage' :class="['status', siliconError ? 'error' : 'success']" role='status'>{{ siliconMessage }}</p>
    </div>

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
        <button v-if='customConnection.apiKey || (!provider.preset && provider.apiKey)' class='text-btn danger' type='button' :disabled='isSaving' @click='removeApiKey(false)'>清除密钥</button>
        <button v-if='isDesktopConfig' class='primary-btn' type='button' :disabled='isOpeningConfig' @click='openConfigFile'>{{ isOpeningConfig ? '打开中…' : '打开配置文件' }}</button>
        <button class='secondary-btn' type='button' :disabled='isConfigLoading' @click='reloadConfig'>{{ isConfigLoading ? '读取中…' : '重新读取配置文件' }}</button>
      </div>
      <p v-if='message' class='status' :class='messageType'>{{ message }}</p>
    </div>
    <div class='settings-card' data-tour="prompt-export">
      <div class='card-heading'>
        <div>
          <h3>不会配置 AI？也可以手动转换</h3>
          <p>导出 Prompt（提示词），把它和资料交给你常用的聊天 AI，生成题库 JSON 后，在「题库资源」中导入。</p>
        </div>
      </div>
      <p class='manual-warning'>手动转换不具备应用内的自动分段、流式接收与校验修复。长资料可能超出聊天 AI 的长度限制，造成漏题或 JSON 截断；请分小批转换，核对完整性后再导入。</p>
      <div class='actions'>
        <button class='secondary-btn' type='button' :disabled='isExportingPrompt' @click='exportPrompt'>{{ isExportingPrompt ? '正在导出…' : '导出 Prompt' }}</button>
      </div>
      <p v-if='promptMessage' class='status' :class='promptMessageType' role='status'>{{ promptMessage }}</p>
    </div>
  </section>
</template>

<script setup lang='ts'>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { buildChatCompletionsEndpoint, DEFAULT_LLM_BASE_URL, fetchAvailableModels, llmFetch, useLlmSettings } from '../composables/useLlmSettings'
import { loadLlmFramework } from '../utils/llmFramework'
import { buildManualConversionPrompt } from '../utils/manualConversionPrompt'
import { saveExportBlob } from '../services/fileService'
import { getSiliconFlowCandidates, SILICONFLOW_API_KEYS_URL, SILICONFLOW_BASE_URL } from '../services/siliconFlow'
import { openExternalUrl } from '../utils/openExternal'

const {
  provider,
  configBackend,
  isConfigLoading,
  loadLlmProviderSettings,
  saveLlmProviderSettings,
  openLlmConfigFile,
  clearLlmApiKey,
} = useLlmSettings()

const showApiKey = ref(false)
const isTesting = ref(false)
const isSaving = ref(false)
const isOpeningConfig = ref(false)
const isFetchingModels = ref(false)
const isExportingPrompt = ref(false)
const promptMessage = ref('')
const promptMessageType = ref<'success' | 'error'>('success')
const availableModels = ref<string[]>([])
const isDropdownOpen = ref(false)
const dropdownRef = ref<HTMLElement | null>(null)
const message = ref('')
const messageType = ref<'success' | 'error'>('success')
const siliconKey = ref('')
const siliconModel = ref('')
const siliconCandidates = ref<Awaited<ReturnType<typeof getSiliconFlowCandidates>>>([])
const isCheckingSilicon = ref(false)
const siliconMessage = ref('')
const siliconError = ref(false)
let siliconCheckController: AbortController | undefined

const apiKeyInputType = computed(() => showApiKey.value ? 'text' : 'password')
const isDesktopConfig = computed(() => configBackend.value === 'tauri')

const customConnection = reactive({ baseUrl: DEFAULT_LLM_BASE_URL, model: '', apiKey: '' })
watch(() => [provider.preset, provider.baseUrl, provider.model, provider.apiKey] as const, ([preset, baseUrl, model, apiKey]) => {
  if (!preset) Object.assign(customConnection, { baseUrl, model, apiKey })
}, { immediate: true })

function handleOutsideClick(event: MouseEvent) {
  if (dropdownRef.value && !dropdownRef.value.contains(event.target as Node)) isDropdownOpen.value = false
}

onMounted(async () => {
  document.addEventListener('click', handleOutsideClick)
  try {
    await loadLlmProviderSettings()
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '无法读取模型设置。', 'error')
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('click', handleOutsideClick)
  siliconCheckController?.abort()
})

function clearSiliconCandidates() {
  siliconCandidates.value = []
  siliconModel.value = ''
  siliconMessage.value = ''
}

function showSiliconMessage(text: string, error = false) {
  siliconMessage.value = text
  siliconError.value = error
}

async function openSiliconFlowApiKeys() {
  try { await openExternalUrl(SILICONFLOW_API_KEYS_URL) } catch {
    showSiliconMessage(`无法打开官方 API 密钥页，请在浏览器访问 ${SILICONFLOW_API_KEYS_URL}。`, true)
  }
}

const guidedApiKey = computed(() => siliconKey.value || (provider.preset ? provider.apiKey.trim() : ''))

async function checkSiliconFlow() {
  if (isCheckingSilicon.value || isSaving.value) return
  clearSiliconCandidates()
  isCheckingSilicon.value = true
  const controller = new AbortController()
  siliconCheckController = controller
  try {
    const candidates = await getSiliconFlowCandidates(guidedApiKey.value, controller.signal)
    siliconCandidates.value = candidates
    siliconModel.value = candidates.find(({ id }) => id === provider.model)?.id ?? candidates[0]?.id ?? ''
    showSiliconMessage(candidates.length ? '密钥已验证，推荐模型的官网输入和输出价格均为免费。请确认后保存。' : '当前没有账号可用且官网标价免费的候选模型。可使用自定义 API 或导出 Prompt。', !candidates.length)
  } catch (error) {
    if (!controller.signal.aborted) showSiliconMessage(error instanceof Error ? error.message : '无法检查连接。', true)
  } finally {
    isCheckingSilicon.value = false
    siliconCheckController = undefined
  }
}

async function saveSiliconFlow() {
  if (isSaving.value || !siliconCandidates.value.some(({ id }) => id === siliconModel.value)) return
  isSaving.value = true
  try {
    await saveLlmProviderSettings({ preset: 'siliconflow-guided', baseUrl: SILICONFLOW_BASE_URL, apiKey: guidedApiKey.value, model: siliconModel.value })
    siliconKey.value = ''
    clearSiliconCandidates()
    showSiliconMessage('连接已保存。可前往「文档转换」。')
  } catch {
    showSiliconMessage('无法保存连接，既有连接未被替换。请重试。', true)
  } finally { isSaving.value = false }
}

function validateConnection(requireKey = true) {
  if (!customConnection.baseUrl.trim()) return '请输入 API 基础地址。'
  try { new URL(customConnection.baseUrl) } catch { return 'API 基础地址无效。' }
  if (!customConnection.model.trim()) return '请输入模型名称。'
  if (requireKey && !customConnection.apiKey.trim()) return '请输入 API 密钥。'
  return ''
}

async function exportPrompt() {
  if (isExportingPrompt.value) return
  isExportingPrompt.value = true
  promptMessage.value = ''
  try {
    const prompt = buildManualConversionPrompt(await loadLlmFramework())
    const saved = await saveExportBlob('别卷-手动转换Prompt.txt', new Blob([prompt], { type: 'text/plain;charset=utf-8' }))
    promptMessageType.value = 'success'
    promptMessage.value = saved ? 'Prompt 已导出。将提示词和资料交给 AI，生成完整 JSON 后到「题库资源」导入。' : '已取消导出。'
  } catch (error) {
    promptMessageType.value = 'error'
    promptMessage.value = error instanceof Error ? error.message : 'Prompt 导出失败，请重试。'
  } finally {
    isExportingPrompt.value = false
  }
}

async function saveSettings() {
  const error = validateConnection(false)
  if (error) return showMessage(error, 'error')
  isSaving.value = true
  try {
    await saveLlmProviderSettings({ ...customConnection })
    siliconMessage.value = ''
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

async function removeApiKey(guided: boolean) {
  if (!guided && provider.preset) {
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
    if (guided) {
      siliconKey.value = ''
      clearSiliconCandidates()
      showSiliconMessage(text)
    } else {
      customConnection.apiKey = ''
      showMessage(text, 'success')
    }
  } catch (error) {
    const text = error instanceof Error ? error.message : '清除密钥失败。'
    if (guided) showSiliconMessage(text, true)
    else showMessage(text, 'error')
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

function showMessage(text: string, type: 'success' | 'error') {
  message.value = text
  messageType.value = type
}
</script>

<style scoped>
.model-settings { width: 100%; min-width: 0; display: flex; flex-direction: column; gap: 16px; }
.settings-card { width: 100%; box-sizing: border-box; padding: 24px; border: 1px solid var(--color-border-divider); border-radius: 12px; background: var(--color-bg-surface); }
.intro-card, .card-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; }
.section-label { display: block; margin-bottom: 8px; color: var(--color-accent); font-size: .72rem; font-weight: 700; letter-spacing: .12em; text-transform: uppercase; }
h3 { margin: 0; font-size: 1.15rem; }
.intro-card p, .card-heading p { margin: 7px 0 0; color: var(--color-text-muted); line-height: 1.65; }
code { font-family: Consolas, 'Courier New', monospace; font-size: .88em; }
.form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 15px; margin-top: 22px; }
.wide-field { grid-column: 1 / -1; }
.field { min-width: 0; display: flex; flex-direction: column; gap: 7px; font-size: .84rem; font-weight: 600; }
.field small { color: var(--color-text-muted); font-size: .73rem; font-weight: 400; overflow-wrap: anywhere; }
.field input, .field select { width: 100%; min-width: 0; box-sizing: border-box; border: 1px solid var(--color-border-input); border-radius: 8px; padding: 10px 11px; outline: none; background: var(--color-bg-input); color: var(--color-text-input); font: inherit; font-weight: 400; }
.field input:focus, .field select:focus { border-color: var(--color-accent); box-shadow: 0 0 0 3px rgba(66, 133, 244, .14); }
.secret-input { display: flex; align-items: stretch; }
.secret-input input { border-radius: 8px 0 0 8px; }
.secret-native-input::-ms-reveal, .secret-native-input::-ms-clear { display: none; }
.secret-native-input::-webkit-credentials-auto-fill-button,
.secret-native-input::-webkit-strong-password-auto-fill-button { display: none !important; visibility: hidden; }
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
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; margin-top: 22px; }
.primary-btn, .secondary-btn, .text-btn { min-height: 38px; border-radius: 8px; padding: 9px 15px; font: inherit; font-size: .86rem; font-weight: 600; cursor: pointer; }
.primary-btn { border: 1px solid var(--color-bg-btn-primary); background: var(--color-bg-btn-primary); color: var(--color-text-btn-primary); }
.secondary-btn { border: 1px solid var(--color-border-btn-mode); background: var(--color-bg-btn-secondary); color: var(--color-text-btn-secondary); }
.primary-btn:disabled, .secondary-btn:disabled, .text-btn:disabled { opacity: .55; cursor: wait; }
.text-btn { border: 0; background: transparent; color: var(--color-text-muted); }
.text-btn.danger { color: #b53a2d; }
.status { margin: 10px 0; padding: 10px 12px; border-radius: 7px; font-size: .85rem; }
.status.success { color: #1f7a48; background: rgba(39, 174, 96, .12); }
.status.error { color: #b53a2d; background: rgba(231, 76, 60, .12); }
.manual-warning { margin: 14px 0 0; color: var(--color-text-muted); font-size: .83rem; line-height: 1.75; }
.silicon-guide { display: grid; gap: 14px; margin-top: 12px; }
.silicon-requirements { margin: 0; line-height: 1.7; }
.silicon-guide a { color: var(--color-accent); }
.silicon-guide small { color: var(--color-text-muted); }
.guide-actions { margin-top: 6px; }
@media (max-width: 620px) {
  .settings-card { padding: 18px; }
  .intro-card, .card-heading, .actions { align-items: stretch; flex-direction: column; }
  .form-grid { grid-template-columns: 1fr; }
  .wide-field { grid-column: auto; }
}
</style>
