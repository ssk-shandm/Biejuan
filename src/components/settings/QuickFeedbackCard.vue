<template>
  <section class="settings-card quick-feedback-card" data-tour="quick-feedback">
    <div class="card-heading">
      <div>
        <span class="section-label">问题反馈</span>
        <h3>快速提交问题或建议</h3>
        <p>
          无需 GitHub 账号，填写后可直接发送到开发者专属反馈收件箱。反馈只包含你填写的内容和可选的脱敏诊断信息，
          不包含题库内容和 API 密钥。
        </p>
      </div>
    </div>

    <div class="feedback-body">
      <div class="feedback-field">
        <span class="feedback-label">反馈类型</span>
        <div class="feedback-categories" role="radiogroup" aria-label="反馈类型">
          <label
            v-for="item in categories"
            :key="item"
            class="feedback-pill"
            :class="{ active: category === item }"
          >
            <input v-model="category" type="radio" name="feedback-category" :value="item" :disabled="isSubmitting" />
            <span>{{ FEEDBACK_CATEGORY_LABELS[item] }}</span>
          </label>
        </div>
      </div>

      <label class="feedback-field">
        <span class="feedback-label-row">
          <span class="feedback-label">标题</span>
          <small>{{ title.length }}/{{ FEEDBACK_CLIENT_LIMITS.maxTitleLength }}</small>
        </span>
        <input
          v-model="title"
          class="url-input"
          type="text"
          :maxlength="FEEDBACK_CLIENT_LIMITS.maxTitleLength"
          placeholder="用一句话概括遇到的问题或建议"
          :disabled="isSubmitting"
        />
      </label>

      <label class="feedback-field">
        <span class="feedback-label-row">
          <span class="feedback-label">问题描述</span>
          <small>{{ description.length }}/{{ FEEDBACK_CLIENT_LIMITS.maxBodyLength }}</small>
        </span>
        <textarea
          v-model="description"
          class="url-input feedback-textarea"
          :maxlength="FEEDBACK_CLIENT_LIMITS.maxBodyLength"
          rows="6"
          placeholder="请描述复现步骤、现象和期望结果。最多包含 2 个链接。"
          :disabled="isSubmitting"
        ></textarea>
      </label>

      <label class="feedback-field">
        <span class="feedback-label">联系方式（可选）</span>
        <input
          v-model="contact"
          class="url-input"
          type="text"
          maxlength="100"
          placeholder="邮箱或称呼，方便开发者回复"
          :disabled="isSubmitting"
        />
      </label>

      <label class="feedback-privacy">
        <input v-model="includeDiagnostics" type="checkbox" :disabled="isSubmitting" />
        <span>附带脱敏后的版本信息与最近 30 条运行日志（不包含题库与密钥）</span>
      </label>

      <p v-if="!hasEndpoint" class="feedback-offline-note">
        当前为离线直连模式：未配置在线反馈中继，请使用下方「在 GitHub 打开预填模板」或「复制反馈内容」提交。
      </p>

      <div class="card-actions feedback-actions">
        <button
          v-if="hasEndpoint"
          class="primary-btn"
          type="button"
          :disabled="isSubmitting || !cooldown.allowed"
          @click="submit"
        >
          {{ submitLabel }}
        </button>
        <button class="secondary-btn" type="button" :disabled="isSubmitting" @click="openGitHubIssue">
          在 GitHub 打开预填模板
        </button>
        <button class="secondary-btn" type="button" :disabled="isSubmitting" @click="copyFeedback">
          复制反馈内容
        </button>
      </div>

      <p v-if="message" class="status" :class="messageType" role="status">{{ message }}</p>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { FEEDBACK_CLIENT_LIMITS, FEEDBACK_ENDPOINT } from '../../config/appInfo'
import { usePlatform } from '../../composables/usePlatform'
import { useRuntimeConsole } from '../../composables/useRuntimeConsole'
import { useVersion } from '../../composables/useVersion'
import {
  FEEDBACK_CATEGORY_LABELS,
  buildDiagnosticsSummary,
  buildGitHubIssueUrl,
  formatFeedbackPlainText,
  formatWaitDuration,
  getFeedbackCooldownState,
  submitFeedback,
  validateFeedbackDraft,
  type FeedbackCategory,
  type FeedbackDraft,
} from '../../services/feedbackService'
import { openExternalUrl } from '../../utils/openExternal'
import { copyTextToClipboard } from '../../utils/questionClipboard'

const categories: FeedbackCategory[] = ['bug', 'ai-converter', 'suggestion']
const hasEndpoint = FEEDBACK_ENDPOINT.length > 0
const { version } = useVersion()
const { platform } = usePlatform()
const { runtimeLogs } = useRuntimeConsole()

const category = ref<FeedbackCategory>('bug')
const title = ref('')
const description = ref('')
const contact = ref('')
const includeDiagnostics = ref(false)
const isSubmitting = ref(false)
const submitPhase = ref<'validating' | 'sending' | ''>('')
const message = ref('')
const messageType = ref<'success' | 'error'>('success')
const now = ref(Date.now())
let cooldownTimer: ReturnType<typeof setInterval> | undefined
let submitController: AbortController | undefined

const platformLabel = computed(() => {
  if (platform.value === 'web') return 'Web'
  if (platform.value === 'android') return 'Android'
  return '桌面'
})

const cooldown = computed(() => getFeedbackCooldownState(now.value))

const submitLabel = computed(() => {
  if (isSubmitting.value) return submitPhase.value === 'sending' ? '正在发送…' : '正在校验…'
  if (!cooldown.value.allowed) {
    return `冷却中（${formatWaitDuration(cooldown.value.retryAfterMs)}）`
  }
  return '提交反馈'
})

function syncCooldownTimer() {
  now.value = Date.now()
  const state = getFeedbackCooldownState(now.value)
  if (state.allowed) {
    if (cooldownTimer) {
      clearInterval(cooldownTimer)
      cooldownTimer = undefined
    }
    return
  }
  if (!cooldownTimer) {
    cooldownTimer = setInterval(() => {
      now.value = Date.now()
      if (getFeedbackCooldownState(now.value).allowed && cooldownTimer) {
        clearInterval(cooldownTimer)
        cooldownTimer = undefined
      }
    }, 1000)
  }
}

function showMessage(text: string, type: 'success' | 'error') {
  message.value = text
  messageType.value = type
}

function currentDraft(): FeedbackDraft {
  return {
    category: category.value,
    title: title.value,
    description: description.value,
    contact: contact.value,
    includeDiagnostics: includeDiagnostics.value,
  }
}

function currentDiagnostics() {
  return includeDiagnostics.value
    ? buildDiagnosticsSummary(version.value, platformLabel.value, runtimeLogs.value)
    : ''
}

function ensureValidDraft(): FeedbackDraft | undefined {
  const draft = currentDraft()
  const validationError = validateFeedbackDraft(draft)
  if (validationError) {
    showMessage(validationError, 'error')
    return undefined
  }
  return draft
}

async function submit() {
  if (!hasEndpoint || isSubmitting.value) return
  if (!cooldown.value.allowed) {
    showMessage(cooldown.value.reason, 'error')
    return
  }
  const draft = ensureValidDraft()
  if (!draft) return
  isSubmitting.value = true
  submitPhase.value = 'validating'
  message.value = ''
  const controller = new AbortController()
  submitController = controller
  try {
    const result = await submitFeedback(draft, {
      version: version.value,
      platform: platformLabel.value,
      logs: runtimeLogs.value,
      endpoint: FEEDBACK_ENDPOINT,
      signal: controller.signal,
      onProgress: (phase) => {
        submitPhase.value = phase
      },
    })
    showMessage(result.message, 'success')
    title.value = ''
    description.value = ''
    syncCooldownTimer()
  } catch (error) {
    if (!controller.signal.aborted) {
      showMessage(error instanceof Error ? error.message : '提交失败，请稍后再试。', 'error')
    }
  } finally {
    isSubmitting.value = false
    submitPhase.value = ''
    if (submitController === controller) submitController = undefined
  }
}

async function openGitHubIssue() {
  const draft = ensureValidDraft()
  if (!draft) return
  try {
    await openExternalUrl(buildGitHubIssueUrl(draft, currentDiagnostics()))
    showMessage('已在浏览器打开 GitHub 预填页面，登录后即可提交。', 'success')
  } catch {
    showMessage('无法打开浏览器，请复制反馈内容后手动前往 GitHub 提交。', 'error')
  }
}

async function copyFeedback() {
  const draft = ensureValidDraft()
  if (!draft) return
  try {
    await copyTextToClipboard(formatFeedbackPlainText(draft, currentDiagnostics()))
    showMessage('反馈内容已复制，可粘贴到 GitHub Issue 或聊天窗口。', 'success')
  } catch {
    showMessage('复制失败，请手动选择文本复制。', 'error')
  }
}

onMounted(syncCooldownTimer)
onBeforeUnmount(() => {
  if (cooldownTimer) clearInterval(cooldownTimer)
  submitController?.abort()
})
</script>

<style scoped>
.feedback-body {
  display: grid;
  gap: 16px;
  margin-top: 20px;
}
.feedback-field {
  display: grid;
  gap: 7px;
  min-width: 0;
}
.feedback-label-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
}
.feedback-label {
  font-size: .86rem;
  font-weight: 600;
}
.feedback-label-row small {
  color: var(--color-text-muted);
  font-size: .74rem;
}
.feedback-categories {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.feedback-pill {
  position: relative;
  display: inline-flex;
  align-items: center;
  padding: 7px 14px;
  border: 1px solid var(--color-border-btn-mode);
  border-radius: 999px;
  background: var(--color-bg-btn-secondary);
  color: var(--color-text-btn-secondary);
  font-size: .83rem;
  font-weight: 600;
  cursor: pointer;
  transition: border-color .18s ease, background-color .18s ease, color .18s ease;
}
.feedback-pill input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: 0;
  opacity: 0;
  pointer-events: none;
}
.feedback-pill.active {
  border-color: var(--color-accent);
  background: var(--color-accent);
  color: #fff;
}
.feedback-pill:focus-within {
  outline: 2px solid var(--color-accent);
  outline-offset: 2px;
}
.feedback-textarea {
  min-height: 128px;
  resize: vertical;
  line-height: 1.6;
}
.feedback-privacy {
  display: flex;
  align-items: flex-start;
  gap: 9px;
  color: var(--color-text-muted);
  font-size: .83rem;
  line-height: 1.55;
  cursor: pointer;
}
.feedback-privacy input {
  margin-top: 3px;
  accent-color: var(--color-accent);
}
.feedback-offline-note {
  margin: 0;
  padding: 10px 12px;
  border: 1px dashed var(--color-border-divider);
  border-radius: 8px;
  background: var(--color-bg-container);
  color: var(--color-text-muted);
  font-size: .82rem;
  line-height: 1.6;
}
.feedback-actions {
  flex-wrap: wrap;
}
</style>
