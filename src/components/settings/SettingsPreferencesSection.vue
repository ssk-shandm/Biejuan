<template>
  <section class="settings-card preferences-card" data-tour="preferences-panel">
    <div class="card-heading">
      <div>
        <span class="section-label">应用偏好</span>
        <h3>显示与更新</h3>
        <p class="card-description">集中管理桌面端的显示模式和版本检查行为。</p>
      </div>
    </div>

    <div class="preference-list">
      <div class="preference-row">
        <span class="preference-copy">
          <strong>桌面做题呈现</strong>
          <small>当前：{{ presentation === 'single' ? '传统' : '滚动' }}。只改变呈现，不改变答题规则；答题前可在此处切换。</small>
        </span>
        <QuizPresentationSwitch :model-value="presentation" @update:model-value="setPresentation" />
      </div>
      <label class="preference-row">
        <span class="preference-copy">
          <strong>黑夜模式</strong>
          <small>切换桌面端的深色界面。</small>
        </span>
        <input
          class="settings-switch"
          type="checkbox"
          :checked="isDarkMode"
          aria-label="黑夜模式"
          @change="setDarkMode(($event.target as HTMLInputElement).checked)"
        />
      </label>
      <label class="preference-row">
        <span class="preference-copy">
          <strong>每次启动时自动检查更新</strong>
          <small>应用启动后自动查询 GitHub 最新 Release。</small>
        </span>
        <input
          class="settings-switch"
          type="checkbox"
          :checked="autoCheckUpdates"
          aria-label="每次启动时自动检查更新"
          @change="setAutoCheckUpdates(($event.target as HTMLInputElement).checked)"
        />
      </label>
    </div>
  </section>
</template>

<script setup lang="ts">
import { useDarkMode } from '../../composables/useDarkMode'
import { useUpdatePreferences } from '../../composables/useUpdatePreferences'
import { useQuizPresentation } from '../../composables/useQuizPresentation'
import QuizPresentationSwitch from '../QuizPresentationSwitch.vue'

const { isDarkMode, toggleDarkMode } = useDarkMode()
const { autoCheckUpdates, setAutoCheckUpdates } = useUpdatePreferences()
const { presentation, setPresentation } = useQuizPresentation()

function setDarkMode(value: boolean) {
  if (isDarkMode.value !== value) toggleDarkMode()
}
</script>
