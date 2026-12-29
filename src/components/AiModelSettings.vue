<template>
  <section class='model-settings'>
    <div class='settings-card intro-card'>
      <div>
        <span class='section-label'>模型连接</span>
        <h3>AI 模型设置</h3>
        <p>可使用硅基流动快捷接入，也可配置其他兼容服务。</p>
      </div>
    </div>

    <SiliconFlowSection />
    <CustomApiSection />
    <ManualPromptExportCard />
  </section>
</template>

<script setup lang='ts'>
import { onMounted, provide, ref } from 'vue'
import { useLlmSettings } from '../composables/useLlmSettings'
import SiliconFlowSection from './settings/SiliconFlowSection.vue'
import CustomApiSection from './settings/CustomApiSection.vue'
import ManualPromptExportCard from './settings/ManualPromptExportCard.vue'
import { MODEL_SETTINGS_CONTEXT } from './settings/modelSettingsContext'
import './settings/settings-shared.css'

const { loadLlmProviderSettings } = useLlmSettings()
const isSaving = ref(false)
const message = ref('')
const messageType = ref<'success' | 'error'>('success')
const siliconMessage = ref('')
const siliconError = ref(false)
const showApiKey = ref(false)

function showMessage(text: string, type: 'success' | 'error') {
  message.value = text
  messageType.value = type
}

function showSiliconMessage(text: string, error = false) {
  siliconMessage.value = text
  siliconError.value = error
}

function clearSiliconMessage() {
  siliconMessage.value = ''
}

provide(MODEL_SETTINGS_CONTEXT, {
  isSaving, message, messageType, showMessage,
  siliconMessage, siliconError, showSiliconMessage, clearSiliconMessage,
  showApiKey,
})

onMounted(async () => {
  try {
    await loadLlmProviderSettings()
  } catch (error) {
    showMessage(error instanceof Error ? error.message : '无法读取模型设置。', 'error')
  }
})
</script>

<style scoped>
.model-settings {
  width: 100%;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
</style>
