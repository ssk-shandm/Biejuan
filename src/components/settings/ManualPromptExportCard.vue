<template>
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
</template>

<script setup lang='ts'>
import { ref } from 'vue'
import { loadLlmFramework } from '../../utils/llmFramework'
import { buildManualConversionPrompt } from '../../utils/manualConversionPrompt'
import { saveExportBlob } from '../../services/fileService'

const isExportingPrompt = ref(false)
const promptMessage = ref('')
const promptMessageType = ref<'success' | 'error'>('success')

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
</script>

<style scoped>
.manual-warning { margin: 14px 0 0; color: var(--color-text-muted); font-size: .83rem; line-height: 1.75; }
</style>
