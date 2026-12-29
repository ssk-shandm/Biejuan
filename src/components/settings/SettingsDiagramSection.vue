<template>
  <section class="settings-card">
    <div class="card-heading">
      <div>
        <span class="section-label">UML 与图表</span>
        <h3>PlantUML Server</h3>
        <p class="card-description">
          可填写自建或第三方 PlantUML SVG 服务地址。留空并保存即可恢复项目默认值。
        </p>
      </div>
    </div>

    <div class="form-group">
      <label class="field-label" for="plantuml-server">服务地址</label>
      <input
        id="plantuml-server"
        v-model="plantUmlServer"
        class="url-input"
        type="url"
        :placeholder="DEFAULT_PLANTUML_SERVER"
        spellcheck="false"
        @keydown.enter.prevent="savePlantUmlServer"
      />
      <p class="effective-url">
        <span>当前生效</span>
        <code>{{ effectivePlantUmlServer }}</code>
      </p>
    </div>

    <div class="card-actions">
      <button class="primary-btn" type="button" @click="savePlantUmlServer">保存地址</button>
      <button class="secondary-btn" type="button" @click="resetPlantUmlServer">恢复默认</button>
    </div>
    <p v-if="plantUmlMessage" class="status" :class="plantUmlMessageType">
      {{ plantUmlMessage }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { onMounted, ref } from 'vue'
import {
  DEFAULT_PLANTUML_SERVER,
  getPlantUmlServerOverride,
  loadDiagramRendererConfig,
  resetPlantUmlServerOverride,
  savePlantUmlServerOverride,
} from '../../utils/diagramConfig'

const plantUmlServer = ref(getPlantUmlServerOverride())
const effectivePlantUmlServer = ref(DEFAULT_PLANTUML_SERVER)
const plantUmlMessage = ref('')
const plantUmlMessageType = ref<'success' | 'error'>('success')

function showPlantUmlMessage(message: string, type: 'success' | 'error') {
  plantUmlMessage.value = message
  plantUmlMessageType.value = type
}

onMounted(async () => {
  effectivePlantUmlServer.value = (await loadDiagramRendererConfig()).plantUml.server
})

async function savePlantUmlServer() {
  try {
    const saved = savePlantUmlServerOverride(plantUmlServer.value)
    plantUmlServer.value = saved
    effectivePlantUmlServer.value = (await loadDiagramRendererConfig()).plantUml.server
    showPlantUmlMessage(saved ? 'PlantUML 地址已保存。' : '已恢复项目默认地址。', 'success')
  } catch (error) {
    showPlantUmlMessage(error instanceof Error ? error.message : '地址格式无效', 'error')
  }
}

async function resetPlantUmlServer() {
  resetPlantUmlServerOverride()
  plantUmlServer.value = ''
  effectivePlantUmlServer.value = (await loadDiagramRendererConfig()).plantUml.server
  showPlantUmlMessage('已恢复项目默认地址。', 'success')
}
</script>
