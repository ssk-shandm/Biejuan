<template>
  <section class="settings-card">
    <div class="card-heading">
      <div>
        <span class="section-label">本地内容</span>
        <h3>题库资源</h3>
        <p class="card-description">
          下方显示应用当前可用的题库。桌面端可将 UTF-8 JSON 文件放入题库目录，再点击刷新题库；合法文件会自动加入列表，无效文件会提示原因。用户目录中的手动 JSON 和 AI 转换题库均可在这里删除，安装包资源目录中的题库保持只读。
        </p>
      </div>
    </div>

    <div class="resource-actions" data-tour="resource-actions">
      <button
        class="resource-btn"
        type="button"
        :disabled="openingLocation !== null"
        @click="handleOpenContentLocation('subjects')"
      >
        <span class="resource-icon" aria-hidden="true">▤</span>
        <span class="resource-copy">
          <strong>题库文件</strong>
          <small>打开可写题库目录</small>
        </span>
        <span class="resource-arrow" aria-hidden="true">›</span>
      </button>
      <button
        class="resource-btn"
        type="button"
        :disabled="openingLocation !== null"
        @click="handleOpenContentLocation('images')"
      >
        <span class="resource-icon" aria-hidden="true">▧</span>
        <span class="resource-copy">
          <strong>题库图库</strong>
          <small>打开可写图库目录</small>
        </span>
        <span class="resource-arrow" aria-hidden="true">›</span>
      </button>
      <button class="resource-btn" type="button" :disabled="isRefreshingBanks" :aria-busy="isRefreshingBanks" @click="emit('refreshBanks')">
        <span class="resource-icon" aria-hidden="true">↻</span>
        <span class="resource-copy">
          <strong>{{ isRefreshingBanks ? '正在校验…' : '刷新题库' }}</strong>
          <small>重新扫描并校验 JSON</small>
        </span>
        <span class="resource-arrow" aria-hidden="true">→</span>
      </button>
    </div>

    <BankManager :banks="banks" :selected-bank="selectedBank" />
    <DataSafetyPanel />
    <p v-if="resourceMessage" class="status" :class="resourceMessageType">
      {{ resourceMessage }}
    </p>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import BankManager from '../BankManager.vue'
import DataSafetyPanel from '../DataSafetyPanel.vue'
import type { BankEntry } from '../../composables/useQuiz'
import { openContentLocation, type ContentLocation } from '../../utils/openContentLocation'

defineProps<{ banks: BankEntry[]; selectedBank: string; isRefreshingBanks?: boolean }>()
const emit = defineEmits<{ refreshBanks: [] }>()

const openingLocation = ref<ContentLocation | null>(null)
const resourceMessage = ref('')
const resourceMessageType = ref<'success' | 'error'>('success')

async function handleOpenContentLocation(location: ContentLocation) {
  openingLocation.value = location
  resourceMessage.value = ''

  try {
    const result = await openContentLocation(location)
    const resourceName = location === 'subjects' ? '题库位置' : '题库图库'
    resourceMessageType.value = 'success'
    resourceMessage.value = result.platform === 'desktop'
      ? `已在文件管理器中打开${resourceName}。`
      : `已在新窗口中打开${resourceName}。`
  } catch (error) {
    resourceMessageType.value = 'error'
    resourceMessage.value = error instanceof Error ? error.message : '无法打开资源位置'
  } finally {
    openingLocation.value = null
  }
}
</script>
