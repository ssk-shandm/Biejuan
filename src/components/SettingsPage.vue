<template>
  <div class="settings-page">
    <div class="settings-shell">
      <aside class="settings-leftbar">
        <div class="leftbar-header">
          <button class="back-btn" type="button" aria-label="返回首页" @click="emit('back')">
            <span aria-hidden="true">←</span>
            <span>返回</span>
          </button>

          <div class="settings-brand">
            <span class="brand-mark" aria-hidden="true">⚙</span>
            <div>
              <h1>设置</h1>
              <p>应用偏好与资源管理</p>
            </div>
          </div>
        </div>

        <nav class="settings-nav" aria-label="设置分类" data-tour="settings-nav">
          <button
            v-for="item in settingsSections"
            :key="item.id"
            type="button"
            class="settings-nav-item"
            :data-tour="`settings-nav-${item.id}`"
            :class="{ active: activeSection === item.id }"
            :aria-current="activeSection === item.id ? 'page' : undefined"
            @click="activeSection = item.id"
          >
            <span class="nav-icon" aria-hidden="true">{{ item.icon }}</span>
            <span class="nav-copy">
              <strong>{{ item.label }}</strong>
              <small>{{ item.description }}</small>
            </span>
          </button>
        </nav>

        <div class="leftbar-footer">
          <span>当前版本</span>
          <strong>v{{ version }}</strong>
        </div>
      </aside>

      <main class="settings-rightcontent">
        <header class="content-header">
          <p class="content-eyebrow">SETTINGS</p>
          <h2>{{ activeSectionMeta.label }}</h2>
          <p>{{ activeSectionMeta.summary }}</p>
          <div class="settings-header-meta">
            <span>{{ banks.length }} 个题库</span>
          </div>
        </header>

        <div ref="contentBody" class="content-body" :class="{ 'content-body-fixed': activeSection === 'runtime-terminal' }">
          <SettingsTourSection v-if="activeSection === 'tour'" @start-tour="emit('startTour')" />
          <!-- 隐藏而不卸载：切到终端时，转换请求和已选资料必须保留。 -->
          <Transition name="settings-tool" appear>
            <div v-if="converterVisited" v-show="activeSection === 'ai-convert'">
              <AiDocumentConverter @configure="activeSection = 'ai-model'" @started="activeSection = 'runtime-terminal'" />
            </div>
          </Transition>
          <Transition name="settings-tool" appear>
            <div v-if="activeSection === 'ai-model'" key="ai-model">
              <AiModelSettings />
            </div>
            <div v-else-if="activeSection === 'runtime-terminal'" key="runtime-terminal" class="terminal-panel" data-tour="terminal-panel">
              <RuntimeTerminal />
            </div>
          </Transition>
          <SettingsResourcesSection
            v-if="activeSection === 'resources'"
            :banks="banks"
            :selected-bank="selectedBank"
            :is-refreshing-banks="isRefreshingBanks"
            @refresh-banks="emit('refreshBanks')"
          />
          <SettingsDiagramSection v-else-if="activeSection === 'diagram'" />
          <SettingsPreferencesSection v-else-if="activeSection === 'preferences'" />
          <SettingsAboutSection v-else-if="activeSection === 'about'" />
        </div>
      </main>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeMount, onBeforeUnmount, ref, watch } from 'vue'
import AiDocumentConverter from './AiDocumentConverter.vue'
import AiModelSettings from './AiModelSettings.vue'
import RuntimeTerminal from './RuntimeTerminal.vue'
import type { BankEntry } from '../composables/useQuiz'
import { useVersion } from '../composables/useVersion'
import SettingsTourSection from './settings/SettingsTourSection.vue'
import SettingsPreferencesSection from './settings/SettingsPreferencesSection.vue'
import SettingsResourcesSection from './settings/SettingsResourcesSection.vue'
import SettingsDiagramSection from './settings/SettingsDiagramSection.vue'
import SettingsAboutSection from './settings/SettingsAboutSection.vue'
import './settings/settings-shared.css'

const props = defineProps<{ banks: BankEntry[]; selectedBank: string; isRefreshingBanks?: boolean; initialSection?: string }>()
const emit = defineEmits<{
  back: []
  refreshBanks: []
  startTour: []
}>()

const settingsSections = [
  {
    id: 'tour',
    icon: '★',
    label: '新手教程',
    description: '重新看一遍引导',
    summary: '高亮讲解做题模式、AI 配置和运行终端的用途，随时可以重看。',
  },
  {
    id: 'preferences',
    icon: '⚙',
    label: '偏好设置',
    description: '显示与更新',
    summary: '管理黑夜模式、自动更新检查等应用偏好。',
  },
  {
    id: 'resources',
    icon: '▣',
    label: '题库资源',
    description: '题库和图库',
    summary: '定位并管理应用使用的本地题库资源。',
  },
  {
    id: 'ai-model',
    icon: '⚙',
    label: 'AI 模型配置',
    description: 'API 与模型',
    summary: '配置题库转换使用的模型服务、密钥和请求参数。',
  },
  {
    id: 'ai-convert',
    icon: '✦',
    label: '文档转换',
    description: 'Word / PDF / Excel',
    summary: '将常见文档资料提取并转换为项目题库 JSON。',
  },
  {
    id: 'diagram',
    icon: '◇',
    label: '图表渲染',
    description: 'PlantUML 服务',
    summary: '配置 UML 图表渲染服务，保留题目中的图表能力。',
  },
  {
    id: 'runtime-terminal',
    icon: '>_',
    label: '\u8FD0\u884C\u7EC8\u7AEF',
    description: '\u9879\u76EE\u8FD0\u884C\u4FE1\u606F',
    summary: '\u67E5\u770B\u9879\u76EE\u516C\u5F00\u7684\u8FD0\u884C\u65E5\u5FD7\u3001\u8B66\u544A\u548C\u9519\u8BEF\u4FE1\u606F\u3002',
  },
  {
    id: 'about',
    icon: 'ⓘ',
    label: '关于与更新',
    description: '版本、项目与许可证',
    summary: '查看项目版本、检查更新以及浏览开源信息。',
  },
] as const

type SettingsSection = (typeof settingsSections)[number]['id']

const SECTION_IDS = settingsSections.map(item => item.id) as SettingsSection[]
function resolveSection(value?: string): SettingsSection | undefined {
  return value && (SECTION_IDS as string[]).includes(value) ? (value as SettingsSection) : undefined
}

const activeSection = ref<SettingsSection>(resolveSection(props.initialSection) ?? 'about')
// 外部切换分区（教程引导需要定位到某个设置页）
watch(() => props.initialSection, value => {
  const target = resolveSection(value)
  if (target && target !== activeSection.value) activeSection.value = target
})
const converterVisited = ref(activeSection.value === 'ai-convert')
const contentBody = ref<HTMLElement | null>(null)
watch(activeSection, section => {
  if (section === 'ai-convert') converterVisited.value = true
})
watch(activeSection, section => {
  if (contentBody.value && (section === 'ai-model' || section === 'ai-convert' || section === 'runtime-terminal')) {
    contentBody.value.scrollTop = 0
  }
}, { flush: 'post' })
const activeSectionMeta = computed(
  () => settingsSections.find((item) => item.id === activeSection.value) ?? settingsSections[0],
)

const { version } = useVersion()
const settingsPageLockClass = 'settings-page-open'

onBeforeMount(() => {
  if (typeof document === 'undefined') return
  document.documentElement.classList.add(settingsPageLockClass)
  document.body.classList.add(settingsPageLockClass)
})

onBeforeUnmount(() => {
  if (typeof document === 'undefined') return
  document.documentElement.classList.remove(settingsPageLockClass)
  document.body.classList.remove(settingsPageLockClass)
})
</script>

<style scoped>
:global(html.settings-page-open),
:global(body.settings-page-open) {
  overflow: hidden;
}

.settings-page {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100vh;
  min-height: 0;
  padding: 24px;
  box-sizing: border-box;
  overflow: hidden;
  color: var(--color-text-primary);
}

.settings-shell {
  width: min(1080px, 100%);
  height: 100%;
  min-height: 0;
  margin: 0 auto;
  display: grid;
  grid-template-columns: 258px minmax(0, 1fr);
  overflow: hidden;
  border: 1px solid var(--color-border-container);
  border-radius: 16px;
  background: var(--color-bg-container);
  box-shadow: var(--color-shadow-container);
}

.settings-leftbar {
  min-width: 0;
  display: flex;
  flex-direction: column;
  border-right: 1px solid var(--color-border-divider);
  background: var(--color-bg-surface);
}

.leftbar-header {
  padding: 24px 20px 18px;
  border-bottom: 1px solid var(--color-border-divider);
}

.settings-brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin-top: 24px;
}

.brand-mark {
  width: 42px;
  height: 42px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  border-radius: 12px;
  background: var(--color-bg-btn-primary);
  color: var(--color-text-btn-primary);
  font-size: 1.25rem;
}

.settings-brand h1 {
  margin: 0;
  font-size: 1.25rem;
  line-height: 1.25;
}

.settings-brand p {
  margin: 4px 0 0;
  color: var(--color-text-muted);
  font-size: .8rem;
}

.settings-nav {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 7px;
  padding: 18px 12px;
}

.settings-nav-item {
  position: relative;
  width: 100%;
  min-width: 0;
  display: flex;
  align-items: center;
  gap: 12px;
  border: 1px solid transparent;
  border-radius: 10px;
  padding: 12px;
  background: transparent;
  color: var(--color-text-primary);
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: transform .18s ease, background-color .18s ease, border-color .18s ease, box-shadow .18s ease;
}

.settings-nav-item::before {
  content: '';
  position: absolute;
  top: 10px;
  bottom: 10px;
  left: -1px;
  width: 3px;
  border-radius: 3px;
  background: transparent;
}

.settings-nav-item:hover {
  background: var(--color-bg-surface-hover);
  transform: translateX(2px);
  box-shadow: 0 5px 12px rgba(15, 23, 42, .05);
}

.settings-nav-item.active {
  border-color: var(--color-border-divider);
  background: var(--color-bg-container);
  color: var(--color-accent);
  box-shadow: inset 3px 0 0 var(--color-accent), 0 6px 16px rgba(15, 23, 42, .045);
}

.settings-nav-item.active::before {
  background: var(--color-accent);
}

.nav-icon {
  width: 30px;
  height: 30px;
  display: grid;
  place-items: center;
  flex: 0 0 auto;
  border-radius: 8px;
  background: var(--color-bg-surface-hover);
  color: inherit;
  font-size: 1rem;
  font-weight: 700;
}

.nav-copy {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.nav-copy strong {
  font-size: .92rem;
}

.nav-copy small {
  overflow: hidden;
  color: var(--color-text-muted);
  font-size: .74rem;
  font-weight: 400;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.leftbar-footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin: auto 20px 0;
  padding: 18px 0 22px;
  border-top: 1px solid var(--color-border-divider);
  color: var(--color-text-muted);
  font-size: .78rem;
}

.leftbar-footer strong {
  color: var(--color-text-primary);
}

.settings-rightcontent {
  min-width: 0;
  min-height: 0;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 38px 42px;
  box-sizing: border-box;
  background: var(--color-bg-container);
}

.content-header {
  flex: 0 0 auto;
  padding-bottom: 24px;
  border-bottom: 1px solid var(--color-border-divider);
}

.content-eyebrow {
  margin: 0 0 8px;
  color: var(--color-accent);
  font-size: .72rem;
  font-weight: 700;
  letter-spacing: .12em;
  text-transform: uppercase;
}

.content-header h2 {
  margin: 0;
  font-size: 1.65rem;
  line-height: 1.25;
}

.content-header > p:last-child {
  margin: 8px 0 0;
  color: var(--color-text-muted);
  line-height: 1.6;
}

.content-body {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  box-sizing: border-box;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 24px 12px 28px;
}

/* 运行终端固定占满剩余空间，日志变长时在终端内部滚动，不撑高页面 */
.content-body.content-body-fixed {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.terminal-panel {
  flex: 1 1 auto;
  min-height: 0;
  display: flex;
}

.settings-header-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 14px;
  color: var(--color-text-muted);
  font-size: .74rem;
}

.back-btn:focus-visible,
.settings-nav-item:focus-visible {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}

@media (prefers-reduced-motion: reduce) {
  .settings-nav-item {
    animation: none !important;
    transition: none !important;
  }
}

@media (max-width: 760px) {
  .settings-page {
    height: 100vh;
    padding: 12px;
  }

  .settings-shell {
    height: 100%;
    min-height: 0;
    grid-template-rows: auto minmax(0, 1fr);
    grid-template-columns: minmax(0, 1fr);
  }

  .settings-leftbar {
    border-right: 0;
    border-bottom: 1px solid var(--color-border-divider);
  }

  .leftbar-header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 14px 16px;
  }

  .settings-brand {
    margin-top: 0;
  }

  .brand-mark {
    width: 36px;
    height: 36px;
    border-radius: 10px;
  }

  .settings-brand p,
  .nav-copy small,
  .leftbar-footer {
    display: none;
  }

  .settings-nav {
    flex: none;
    flex-direction: row;
    gap: 6px;
    overflow-x: auto;
    padding: 10px 12px 12px;
    scrollbar-width: thin;
  }

  .settings-nav-item {
    width: auto;
    flex: 0 0 auto;
    padding: 9px 11px;
  }

  .settings-nav-item::before {
    top: auto;
    right: 10px;
    bottom: -1px;
    left: 10px;
    width: auto;
    height: 3px;
  }

  .nav-icon {
    width: 26px;
    height: 26px;
  }

  .settings-rightcontent {
    min-height: 0;
    padding: 26px 22px;
  }
}

@media (max-width: 520px) {
  .settings-brand h1 {
    font-size: 1.05rem;
  }

  .back-btn {
    padding-inline: 8px;
  }

  .settings-rightcontent {
    padding: 22px 16px;
  }

  .content-header h2 {
    font-size: 1.4rem;
  }
}
</style>
