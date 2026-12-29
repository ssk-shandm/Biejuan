<template>
  <section
    class="ai-converter"
    @dragenter.prevent="onDragEnter"
    @dragover.prevent="onDragOver"
    @dragleave.prevent="onDragLeave"
    @drop.prevent="handleDrop"
  >
    <div class="panel-card intro-card">
      <div>
        <span class="section-label">统一题库格式</span>
        <h3>文档转换</h3>
        <p>提取 Word、PPT、PDF、Excel 和文本资料后，由 AI 分析文档结构、识别题目与答案区，再经 Schema 校验与自动修复生成题库 JSON。</p>
      </div>
      <button v-if="!modelConfigured" class="secondary-action" type="button" @click="emit('configure')">去配置 AI</button>
    </div>

    <div class="format-strip" aria-label="支持的文档格式">
      <span><b>W</b> Word .docx</span><span><b>S</b> PPT .pptx</span><span><b>P</b> PDF + OCR</span>
      <span><b>X</b> Excel .xlsx</span><span><b>T</b> TXT / MD / CSV</span>
    </div>

    <div class="panel-card">
      <div class="step-heading">
        <span class="step-index">1</span>
        <div><h4>选择原始资料</h4><p>文件先在本地提取文字，点击转换后才发送给已配置的模型服务。</p></div>
      </div>
      <div class="form-grid">
        <label class="field"><span>题库名称</span><input v-model.trim="bankName" type="text" placeholder="留空则由 AI 自动命名" :disabled="isConverting" /></label>
        <label class="field"><span>起始题号</span><input v-model.number="startNumber" type="number" min="1" /></label>
      </div>
      <label
        class="file-picker"
        :class="{ dragging: isDragging, busy: isExtracting }"
        data-tour="converter-drop"
      >
        <input ref="fileInput" multiple type="file" :accept="fileAccept" :disabled="isExtracting || isConverting" @change="handleFileChange" />
        <span class="file-icon">{{ isExtracting ? '…' : '＋' }}</span>
        <span class="file-copy">
          <strong>{{ isExtracting ? '正在提取文档内容…' : sourceName || '选择或拖入文档' }}</strong>
          <small v-if="sourceName && !isExtracting">{{ sourceFormatLabel }} · {{ sourceText.length.toLocaleString() }} 个字符</small>
          <small v-else>DOCX / PPTX / PDF / XLSX / TXT / Markdown / JSON / CSV</small>
        </span>
      </label>
      <p class="format-note">旧版 <code>.doc</code>、<code>.xls</code>、<code>.ppt</code> 请先另存为 DOCX、XLSX、PPTX；扫描 PDF 会自动执行 OCR，首次使用需要下载语言数据。</p>
      <div v-if="sourceFiles.length" class="document-list">
        <div v-for="item in sourceFiles" :key="item.id" class="document-row" :class="item.status">
          <span>{{ item.status === 'ready' ? '✓' : item.status === 'error' ? '!' : '…' }}</span>
          <div><strong>{{ item.name }}</strong><small>{{ item.status === 'error' ? '未能读取，详情见运行终端' : item.message }}</small></div>
        </div>
      </div>
      <label class="privacy-check"><input v-model="allowRemoteProcessing" type="checkbox" :disabled="isConverting" /><span>我确认可以将提取后的文本发送到已配置的第三方模型服务。</span></label>
      <div v-if="provider.preset" class="guided-pricing">
        <button class='secondary-action' type='button' :disabled='isConverting' @click='openPricing'>查看所选模型的官网价格</button>
        <p class='format-note'>开始转换前，应用会自动从官网核实所选模型的输入和输出均免费。查不到价格或模型已收费时，不会发送文档，也不会自动切换模型。</p>
      </div>
      <div class="convert-actions">
        <div class="inline-actions">
          <button class="primary-action" type="button" :disabled="isConverting || isExtracting || frameworkStatus!=='ready'" @click="convertDocument">{{ isConverting ? '正在转换…' : '开始转换为题库 JSON' }}</button>
          <button v-if="isConverting" class="secondary-action" type="button" @click="cancelConversion">取消</button>
        </div>
      </div>
    </div>
  </section>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { useLlmSettings } from '../composables/useLlmSettings'
import { useDocumentConversion } from '../composables/useDocumentConversion'
import { addRuntimeLog } from '../composables/useRuntimeConsole'
import { showGlobalToast } from '../composables/useToast'
import { SUPPORTED_EXTENSIONS } from '../services/documentExtractor'
import { usePlatform } from '../composables/usePlatform'
import { siliconFlowModelPage } from '../config/siliconFlowPricing'
import { openExternalUrl } from '../utils/openExternal'

const emit = defineEmits<{ configure: []; started: [] }>()

// Android WebView 把扩展名转成 MIME 过滤，.md/.xlsm 等无法映射的格式会在系统选择器里变灰；
// Android 上不设过滤，由 readSourceFiles 按扩展名校验
const { isAndroid } = usePlatform()
const fileAccept = computed(() =>
  isAndroid.value ? undefined : SUPPORTED_EXTENSIONS.map((extension) => `.${extension}`).join(','),
)
const { provider } = useLlmSettings()
const {
  frameworkStatus,
  bankName,
  startNumber,
  sourceName,
  sourceExtension,
  sourceText,
  sourceFiles,
  allowRemoteProcessing,
  isExtracting,
  isConverting,
  modelConfigured,
  ensureConverterReady,
  readSourceFiles,
  startConversion,
  cancelConversion,
} = useDocumentConversion()
const isDragging = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const sourceFormatLabel = computed(
  () =>
    ({
      docx: 'Word 文档',
      pptx: 'PowerPoint 演示文稿',
      pdf: 'PDF 文档',
      xlsx: 'Excel 工作簿',
      xlsm: 'Excel 工作簿',
      txt: '纯文本',
      md: 'Markdown',
      markdown: 'Markdown',
      json: 'JSON',
      csv: 'CSV',
      batch: '多个文件',
    })[sourceExtension.value] ?? '文档',
)

onMounted(() => void ensureConverterReady())

function addTerminalLine(level: 'info' | 'warn' | 'error', text: string) {
  addRuntimeLog(level, text)
}

async function handleFileChange(event: Event) {
  const files = Array.from((event.target as HTMLInputElement).files ?? [])
  try {
    if (files.length) await readSourceFiles(files)
  } finally {
    if (fileInput.value) fileInput.value.value = ''
  }
}

// ── 拖拽导入 ──
// dragenter / dragleave 会在进入或离开子元素时反复触发，导致高亮闪烁甚至丢失 drop。
// 用计数器记录进入次数，只有计数归零才视为真正离开。
let dragDepth = 0
function onDragEnter(event: DragEvent) {
  event.preventDefault()
  if (isExtracting.value || isConverting.value) return
  dragDepth += 1
  isDragging.value = true
}
function onDragOver(event: DragEvent) {
  event.preventDefault()
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
}
function onDragLeave(event: DragEvent) {
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) isDragging.value = false
}
async function handleDrop(event: DragEvent) {
  event.preventDefault()
  dragDepth = 0
  isDragging.value = false
  if (isExtracting.value || isConverting.value) return
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (!files.length) {
    addTerminalLine(
      'warn',
      '拖入的内容里没有可读取的文件。如果是文件夹或网页链接，请改为直接选择文件。',
    )
    return
  }
  await readSourceFiles(files)
}

async function openPricing() {
  const url = siliconFlowModelPage(provider.model)
  try {
    await openExternalUrl(url)
  } catch {
    showGlobalToast(`请在浏览器访问 ${url}`, 'error', 8000)
  }
}

function convertDocument() {
  return startConversion(() => emit('started'))
}
</script>

<style scoped>
.ai-converter {
  display: grid;
  gap: 18px;
}

.panel-card {
  min-width: 0;
  padding: 22px;
  border: 1px solid var(--color-border-container);
  border-radius: 12px;
  background: var(--color-bg-container);
  box-shadow: 0 5px 18px rgba(0, 0, 0, .04);
}

.intro-card,
.convert-actions {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 18px;
}

.section-label {
  display: inline-block;
  color: var(--color-accent);
  font-size: .72rem;
  font-weight: 700;
  letter-spacing: .08em;
  text-transform: uppercase;
}

h3,
h4,
p {
  margin-top: 0;
}

.intro-card h3 {
  margin: 7px 0 6px;
  color: var(--color-text-primary);
}

.intro-card p,
.step-heading p {
  max-width: 720px;
  margin-bottom: 0;
  color: var(--color-text-muted);
  line-height: 1.6;
}

.format-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.format-strip span {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 10px;
  border: 1px solid var(--color-border-divider);
  border-radius: 999px;
  color: var(--color-text-muted);
  font-size: .8rem;
}

.format-strip b {
  display: grid;
  width: 22px;
  height: 22px;
  place-items: center;
  border-radius: 6px;
  color: #fff;
  background: var(--color-accent);
  font-size: .72rem;
}

.step-heading {
  display: flex;
  gap: 12px;
  margin-bottom: 18px;
}

.step-index {
  display: grid;
  width: 28px;
  height: 28px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 50%;
  color: #fff;
  background: var(--color-accent);
  font-weight: 700;
}

.step-heading h4 {
  margin: 2px 0 5px;
  color: var(--color-text-primary);
}

.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.field {
  display: grid;
  gap: 7px;
  color: var(--color-text-primary);
  font-size: .86rem;
  font-weight: 600;
}

.field small,
.format-note {
  color: var(--color-text-muted);
  font-size: .76rem;
  font-weight: 400;
}

.field input,
.field textarea {
  width: 100%;
  box-sizing: border-box;
  border: 1px solid var(--color-border-container);
  border-radius: 7px;
  padding: 10px 11px;
  color: var(--color-text-primary);
  background: var(--color-bg-base);
  font: inherit;
  line-height: 1.5;
  resize: vertical;
}

.field input:focus,
.field textarea:focus {
  border-color: var(--color-accent);
  outline: 2px solid color-mix(in srgb, var(--color-accent) 20%, transparent);
  outline-offset: 1px;
}

.source-field {
  margin-top: 16px;
}

.file-picker {
  display: flex;
  align-items: center;
  gap: 13px;
  margin-top: 16px;
  padding: 17px;
  border: 1px dashed var(--color-border-container);
  border-radius: 9px;
  color: var(--color-text-primary);
  background: var(--color-bg-base);
  cursor: pointer;
  transition: border-color .18s ease, background .18s ease;
}

.file-picker:hover,
.file-picker.dragging {
  border-color: var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 6%, var(--color-bg-base));
}

.file-picker.busy {
  cursor: wait;
}

.file-picker input {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  opacity: 0;
}

.file-icon {
  display: grid;
  width: 38px;
  height: 38px;
  flex: 0 0 auto;
  place-items: center;
  border-radius: 10px;
  color: var(--color-accent);
  background: color-mix(in srgb, var(--color-accent) 13%, transparent);
  font-size: 1.2rem;
}

.file-copy {
  display: grid;
  gap: 4px;
  min-width: 0;
}

.file-copy strong {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-copy small {
  color: var(--color-text-muted);
}

.format-note {
  margin: 10px 0 0;
}

.format-note code {
  font-family: Consolas, 'Courier New', monospace;
}

.document-list { display:grid; gap:7px; margin-top:14px; }
.document-row { display:flex; align-items:center; gap:10px; padding:9px 11px; border:1px solid var(--color-border-divider); border-radius:8px; background:var(--color-bg-base); }
.document-row > span { width:22px; height:22px; display:grid; place-items:center; flex:0 0 auto; border-radius:50%; color:#fff; background:#9ba6b2; font-size:.72rem; }
.document-row.ready > span { background:#27ae60; }
.document-row.error > span { background:#e06c75; }
.document-row > div { display:grid; gap:2px; min-width:0; }
.document-row strong { overflow:hidden; color:var(--color-text-primary); font-size:.82rem; text-overflow:ellipsis; white-space:nowrap; }
.document-row small { color:var(--color-text-muted); font-size:.72rem; }
.privacy-check {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  margin-top: 15px;
  color: var(--color-text-muted);
  font-size: .8rem;
  line-height: 1.5;
}

.privacy-check input {
  margin-top: 3px;
  accent-color: var(--color-accent);
}

.guided-pricing { margin-top: 12px; }

.convert-actions {
  align-items: center;
  margin-top: 16px;
}

.primary-action,
.secondary-action {
  border: 1px solid transparent;
  border-radius: 7px;
  padding: 10px 14px;
  font: inherit;
  cursor: pointer;
}

.primary-action {
  color: #fff;
  background: var(--color-accent);
}

.primary-action:hover:not(:disabled) { filter: brightness(1.06); }
.primary-action:disabled { cursor: not-allowed; opacity: .55; }

.secondary-action {
  border-color: var(--color-border-container);
  color: var(--color-text-primary);
  background: transparent;
}

.inline-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

@media (max-width: 720px) {
  .intro-card,
  .convert-actions {
    flex-direction: column;
  }

  .form-grid {
    grid-template-columns: 1fr;
  }

  .convert-actions {
    align-items: stretch;
  }
}
</style>
