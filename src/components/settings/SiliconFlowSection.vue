<template>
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
        <button class='text-btn danger' type='button' :disabled='isSaving || isCheckingSilicon' @click='removeApiKey'>清除密钥</button>
      </div>
    </div>
    <p v-if='siliconMessage' :class="['status', siliconError ? 'error' : 'success']" role='status'>{{ siliconMessage }}</p>
  </div>
</template>

<script setup lang='ts'>
import { computed, onBeforeUnmount, ref } from 'vue'
import { useLlmSettings } from '../../composables/useLlmSettings'
import { getSiliconFlowCandidates, normalizeSiliconFlowApiKey, SILICONFLOW_API_KEYS_URL, SILICONFLOW_BASE_URL } from '../../services/siliconFlow'
import { openExternalUrl } from '../../utils/openExternal'
import { useModelSettingsContext } from './modelSettingsContext'

const { provider, configBackend, isConfigLoading, saveLlmProviderSettings, clearLlmApiKey } = useLlmSettings()
const { isSaving, showApiKey, siliconMessage, siliconError, showSiliconMessage } = useModelSettingsContext()

const siliconKey = ref('')
const siliconModel = ref('')
const siliconCandidates = ref<Awaited<ReturnType<typeof getSiliconFlowCandidates>>>([])
const isCheckingSilicon = ref(false)
let siliconCheckController: AbortController | undefined

const isDesktopConfig = computed(() => configBackend.value === 'tauri')
const guidedApiKey = computed(() => siliconKey.value || (provider.preset ? provider.apiKey.trim() : ''))

function clearSiliconCandidates() {
  siliconCandidates.value = []
  siliconModel.value = ''
  siliconMessage.value = ''
}

async function openSiliconFlowApiKeys() {
  try { await openExternalUrl(SILICONFLOW_API_KEYS_URL) } catch {
    showSiliconMessage(`无法打开官方 API 密钥页，请在浏览器访问 ${SILICONFLOW_API_KEYS_URL}。`, true)
  }
}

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
    const apiKey = normalizeSiliconFlowApiKey(guidedApiKey.value)
    await saveLlmProviderSettings({ preset: 'siliconflow-guided', baseUrl: SILICONFLOW_BASE_URL, apiKey, model: siliconModel.value })
    siliconKey.value = ''
    clearSiliconCandidates()
    showSiliconMessage('连接已保存。可前往「文档转换」。')
  } catch {
    showSiliconMessage('无法保存连接，既有连接未被替换。请重试。', true)
  } finally { isSaving.value = false }
}

async function removeApiKey() {
  isSaving.value = true
  try {
    await clearLlmApiKey()
    showApiKey.value = false
    const text = isDesktopConfig.value ? '本地配置文件中的 API 密钥已清除。' : '当前会话的 API 密钥已清除。'
    siliconKey.value = ''
    clearSiliconCandidates()
    showSiliconMessage(text)
  } catch (error) {
    showSiliconMessage(error instanceof Error ? error.message : '清除密钥失败。', true)
  } finally { isSaving.value = false }
}

onBeforeUnmount(() => {
  siliconCheckController?.abort()
})
</script>

<style scoped>
.silicon-guide { display: grid; gap: 14px; margin-top: 12px; }
.silicon-requirements { margin: 0; line-height: 1.7; }
.silicon-guide a { color: var(--color-accent); }
.silicon-guide small { color: var(--color-text-muted); }
.guide-actions { margin-top: 6px; }
</style>
