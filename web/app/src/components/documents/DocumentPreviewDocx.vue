<script setup lang="ts">
/**
 * @fileoverview 共享 Word 原件预览：支持适应宽度自动缩放、手动缩放控制、
 * 纸面防裁切居中、暗色主题白纸黑字锁死、中文回退字体与轻量水印叠层。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { renderAsync } from 'docx-preview'
import { DtButton, DtSpinner } from '@dt/ui'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = withDefaults(
  defineProps<{
    blob: Blob
    fitWidth?: boolean
    watermarkText?: string
  }>(),
  { fitWidth: false, watermarkText: '' },
)
const emit = defineEmits<{ rendered: [host: HTMLElement] }>()

const viewport = ref<HTMLElement | null>(null)
const host = ref<HTMLElement | null>(null)
const isLoading = ref(true)
const failure = ref('')
const autoFit = ref(false)
const manualScale = ref(1)
const naturalWidth = ref(0)
const naturalHeight = ref(0)
const containerWidth = ref(0)
let isAlive = true
let observer: ResizeObserver | null = null
const raced = useRacedFetch()

watch(
  () => props.fitWidth,
  (next) => {
    autoFit.value = next
    if (next) measure()
  },
  { immediate: true },
)

const scale = computed(() => {
  if (!autoFit.value) return manualScale.value
  if (naturalWidth.value <= 0 || containerWidth.value <= 0) return 1
  const usable = Math.max(240, containerWidth.value - 32)
  return Math.max(0.35, Math.min(1.25, usable / naturalWidth.value))
})

const scalePercent = computed(() => Math.round(scale.value * 100))

const stageStyle = computed(() => {
  if (naturalWidth.value <= 0 || naturalHeight.value <= 0) return {}
  return {
    width: `${Math.round(naturalWidth.value * scale.value)}px`,
    height: `${Math.round(naturalHeight.value * scale.value)}px`,
  }
})

const paperStyle = computed(() => ({
  width: naturalWidth.value > 0 ? `${naturalWidth.value}px` : undefined,
  transform: scale.value === 1 ? 'none' : `scale(${scale.value})`,
  transformOrigin: 'top left',
}))

function measure(): void {
  const box = host.value
  const scroller = viewport.value
  if (!box || !scroller) return
  containerWidth.value = scroller.clientWidth
  const wrapper = box.querySelector('.docx-wrapper')
  const firstPage = box.querySelector('section.docx')
  const pageWidth =
    firstPage instanceof HTMLElement
      ? firstPage.offsetWidth
      : wrapper instanceof HTMLElement
        ? wrapper.scrollWidth
        : box.scrollWidth
  const totalHeight =
    wrapper instanceof HTMLElement ? wrapper.scrollHeight : box.scrollHeight
  if (pageWidth > 0) naturalWidth.value = pageWidth
  if (totalHeight > 0) naturalHeight.value = totalHeight
}

function zoomStep(delta: number): void {
  const current = autoFit.value ? scale.value : manualScale.value
  autoFit.value = false
  manualScale.value = Math.max(
    0.4,
    Math.min(2, Math.round((current + delta) * 10) / 10),
  )
}

function resetZoom(): void {
  autoFit.value = false
  manualScale.value = 1
}

function enableFit(): void {
  autoFit.value = true
  measure()
}

async function render(blob: Blob): Promise<void> {
  isLoading.value = true
  failure.value = ''
  naturalWidth.value = 0
  naturalHeight.value = 0
  await nextTick()
  const box = host.value
  if (box === null || !isAlive) {
    isLoading.value = false
    return
  }
  await raced.run(
    async () => {
      const detached = document.createElement('div')
      await renderAsync(blob, detached, undefined, {
        className: 'docx',
        inWrapper: true,
        breakPages: true,
        ignoreLastRenderedPageBreak: true,
        renderHeaders: true,
        renderFooters: true,
        renderFootnotes: true,
        // ⚠ 安全边界：不渲染 AltChunk 外部内嵌内容
        renderAltChunks: false,
        renderChanges: false,
        renderComments: false,
        useBase64URL: true,
      })
      return detached
    },
    {
      ok: (rendered) => {
        box.replaceChildren(...Array.from(rendered.childNodes))
        emit('rendered', box)
        void nextTick(() => {
          if (isAlive) measure()
        })
      },
      fail: () => {
        failure.value = 'Word 文档预览失败。请下载原件后使用 Word 查看。'
      },
      settled: () => {
        if (isAlive) isLoading.value = false
      },
    },
  )
}

watch(() => props.blob, render, { immediate: true })

onMounted(() => {
  if (viewport.value && typeof ResizeObserver !== 'undefined') {
    observer = new ResizeObserver(() => measure())
    observer.observe(viewport.value)
  }
})

onUnmounted(() => {
  isAlive = false
  observer?.disconnect()
  observer = null
  raced.cancel()
})
</script>

<template>
  <div class="doc-docx-shell">
    <div
      v-if="!isLoading && !failure && naturalWidth > 0"
      class="doc-docx__bar"
      role="toolbar"
      aria-label="文档缩放控制"
    >
      <DtButton
        size="xs"
        :variant="autoFit ? 'solid' : 'ghost'"
        @click="enableFit"
      >
        适应宽度
      </DtButton>
      <DtButton size="xs" variant="ghost" @click="zoomStep(-0.1)">−</DtButton>
      <DtButton size="xs" variant="ghost" @click="resetZoom">
        {{ scalePercent }}%
      </DtButton>
      <DtButton size="xs" variant="ghost" @click="zoomStep(0.1)">+</DtButton>
    </div>
    <div ref="viewport" class="doc-docx">
      <DtSpinner v-if="isLoading" />
      <p v-if="failure !== ''" class="doc-docx__failed">{{ failure }}</p>
      <div class="doc-docx__stage" :style="stageStyle">
        <div
          ref="host"
          class="doc-docx__paper"
          :style="paperStyle"
          :data-has-watermark="props.watermarkText ? 'true' : undefined"
        />
        <div
          v-if="!isLoading && !failure && props.watermarkText"
          class="doc-docx__watermark"
          aria-hidden="true"
        >
          <span v-for="n in 6" :key="n" class="doc-docx__watermark-item">
            {{ props.watermarkText }}
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style lang="scss">
/* ⚠ 这一段**不能 scoped**：docx-preview 运行时插入的节点无 data-v 属性，全部约束在 .doc-docx-shell 下。 */
.doc-docx-shell {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  overflow: hidden;
  background: var(--surface-sunken);
}

.doc-docx__bar {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  padding: 4px 10px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.doc-docx {
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  align-items: flex-start;
  padding: 16px;
  overflow: auto;
  background: var(--surface-sunken);

  &__failed {
    margin: auto;
    color: var(--text-secondary);
    font-size: 0.8125rem;
  }

  &__stage {
    position: relative;
    margin-inline: auto;
    flex-shrink: 0;
  }

  &__paper {
    position: relative;
  }

  &__watermark {
    position: absolute;
    inset: 0;
    display: grid;
    grid-template-columns: repeat(2, 1fr);
    align-items: center;
    justify-items: center;
    overflow: hidden;
    pointer-events: none;
    user-select: none;
  }

  &__watermark-item {
    transform: rotate(-30deg);
    font-size: 2rem;
    font-weight: 600;
    letter-spacing: 0.15em;
    color: var(--fx-const-ink);
    opacity: 0.1;
    white-space: nowrap;
  }

  /* 纸张是白的、字是黑的——强制纸面墨色，避免暗色大屏出现白底白字。 */
  .docx-wrapper {
    padding: 0;
    background: transparent;

    > section.docx {
      margin-bottom: 12px;
      margin-inline: 0;
      background: var(--fx-const-paper) !important;
      color: var(--fx-const-ink) !important;
      font-family:
        '宋体', 'SimSun', 'Songti SC', 'STSong', 'Microsoft YaHei', sans-serif;
      box-shadow: var(--fx-shadow-menu);

      table {
        table-layout: fixed;
        max-width: 100%;
      }

      th,
      td {
        overflow-wrap: break-word;
        word-break: normal;
      }
    }
  }
}
</style>
