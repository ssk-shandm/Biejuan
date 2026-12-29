<template>
  <section class="settings-card update-card">
    <div class="card-heading">
      <div>
        <span class="section-label">版本管理</span>
        <h3>应用更新</h3>
        <p>检查新版本并前往发布页面下载安装包。</p>
      </div>
      <span class="version-badge">v{{ version }}</span>
    </div>

    <div class="setting-row">
      <div>
        <strong>检查更新</strong>
        <p>当前安装版本为 v{{ version }}</p>
      </div>
      <button class="primary-btn" type="button" :disabled="isUpdating" @click="checkUpdate">
        {{ isUpdating ? '检查中…' : '立即检查' }}
      </button>
    </div>

    <p v-if="updateError === 'already-latest'" class="status success">已是最新版本。</p>
    <p v-else-if="updateError" class="status error">{{ updateError }}</p>
  </section>

  <section class="settings-card about-detail">
    <header class="about-header">
      <img class="about-mark" src="/app-icon.png" alt="别卷图标" />
      <div>
        <span class="section-label">应用信息</span>
        <h3>{{ APP_NAME }}</h3>
        <p>简洁、离线友好的刷题与错题复习工具</p>
      </div>
    </header>

    <dl class="about-list">
      <div>
        <dt>版本号</dt>
        <dd><button class="link-btn" type="button" @click="openLink(RELEASES_URL)">v{{ version }}</button></dd>
      </div>
      <div>
        <dt>版权</dt>
        <dd><button class="link-btn" type="button" @click="openLink(REPOSITORY_URL)">{{ COPYRIGHT_LINE }}</button></dd>
      </div>
      <div>
        <dt>许可证</dt>
        <dd><button class="link-btn" type="button" @click="openLink(LICENSE_URL)">{{ LICENSE_NAME }}</button></dd>
      </div>
      <div>
        <dt>项目仓库</dt>
        <dd>
          <button class="link-btn repository-link" type="button" @click="openLink(REPOSITORY_URL)">
            {{ REPOSITORY_URL }}
          </button>
        </dd>
      </div>
      <div>
        <dt>图表支持</dt>
        <dd>Mermaid / PlantUML</dd>
      </div>
    </dl>

    <p v-if="openError" class="status error">{{ openError }}</p>
  </section>
</template>

<script setup lang="ts">
import { ref } from 'vue'
import { useVersion } from '../../composables/useVersion'
import {
  APP_NAME,
  COPYRIGHT_LINE,
  LICENSE_NAME,
  LICENSE_URL,
  RELEASES_URL,
  REPOSITORY_URL,
} from '../../config/appInfo'
import { openExternalUrl } from '../../utils/openExternal'

const { version, isUpdating, updateError, checkUpdate } = useVersion()
const openError = ref('')

async function openLink(url: string) {
  openError.value = ''
  try {
    await openExternalUrl(url)
  } catch (error) {
    openError.value = error instanceof Error ? error.message : '无法打开链接'
  }
}
</script>
