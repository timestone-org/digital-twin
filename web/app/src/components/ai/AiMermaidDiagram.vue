<script setup lang="ts">
/**
 * @fileoverview 交互式 Mermaid 图表展示组件，支持缩放、源码查看、复制、导出 SVG 与弹窗放大预览。
 */
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { observeThemeChange } from '@dt/tokens'
import { DtButton, DtCard, DtIcon, DtModal, DtNotice, DtSpinner } from '@dt/ui'
import { renderMermaidSvg } from '@/features/knowledgeChat/mermaidRender'

const props = withDefaults(
  defineProps<{
    code: string
    title?: string
    compact?: boolean
  }>(),
  { title: '流程图', compact: false },
)

const MIN_ZOOM = 0.5 // 流程图最小缩放倍率
const MAX_ZOOM = 2.25 // 流程图最大缩放倍率
const ZOOM_STEP = 0.25 // 单次缩放步长
const COPY_RESET_MS = 1800 // 复制成功提示自动恢复毫秒数

const stage = ref<HTMLElement | null>(null)
const modalStage = ref<HTMLElement | null>(null)
const isRendering = ref(false)
const renderError = ref('')
const showSource = ref(false)
const isExpanded = ref(false)
const zoom = ref(1)
const isCopied = ref(false)
const svgMarkup = ref('')
let renderSeq = 0
let detachTheme: (() => void) | null = null
let copyTimer: ReturnType<typeof setTimeout> | null = null
let isDisposed = false

const zoomPercent = computed(() => `${Math.round(zoom.value * 100)}%`)

/** 放大流程图显示倍率。 */
function zoomIn(): void {
  zoom.value = Math.min(
    MAX_ZOOM,
    Math.round((zoom.value + ZOOM_STEP) * 100) / 100,
  )
}

/** 缩小流程图显示倍率。 */
function zoomOut(): void {
  zoom.value = Math.max(
    MIN_ZOOM,
    Math.round((zoom.value - ZOOM_STEP) * 100) / 100,
  )
}

/** 将流程图缩放倍率重置为原始比例。 */
function resetZoom(): void {
  zoom.value = 1
}

/**
 * 将已净化的 SVG 节点安全挂载至目标容器。
 * @param target 渲染容器元素
 * @param svg 已净化的 SVG 根节点
 */
function mountCleanSvg(target: HTMLElement | null, svg: SVGSVGElement): void {
  if (target === null) return
  const imported = document.importNode(svg, true)
  target.replaceChildren(imported)
}

/** 按当前源码与主题重新渲染流程图内容。 */
async function renderDiagram(): Promise<void> {
  const source = props.code.trim()
  if (source === '') return
  renderSeq += 1
  const current = renderSeq
  isRendering.value = true
  renderError.value = ''
  try {
    const result = await renderMermaidSvg(source, stage.value)
    if (isDisposed || current !== renderSeq) return
    svgMarkup.value = result.svgMarkup
    mountCleanSvg(stage.value, result.svgNode)
    if (isExpanded.value && modalStage.value !== null) {
      mountCleanSvg(modalStage.value, result.svgNode)
    }
  } catch (error) {
    if (isDisposed || current !== renderSeq) return
    renderError.value =
      error instanceof Error ? error.message : '流程图渲染失败，请查看源码。'
  } finally {
    if (!isDisposed && current === renderSeq) {
      isRendering.value = false
    }
  }
}

/** 复制当前流程图 Mermaid 源码至系统剪贴板。 */
async function copySource(): Promise<void> {
  try {
    await navigator.clipboard?.writeText(props.code)
    isCopied.value = true
    if (copyTimer !== null) clearTimeout(copyTimer)
    copyTimer = setTimeout(() => {
      isCopied.value = false
      copyTimer = null
    }, COPY_RESET_MS)
  } catch {
    return
  }
}

/** 将当前已渲染的流程图导出为本地 SVG 文件。 */
function downloadSvg(): void {
  if (svgMarkup.value === '') return
  const blob = new Blob([svgMarkup.value], {
    type: 'image/svg+xml;charset=utf-8',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `${props.title.replace(/[\\/:*?"<>|]/g, '_') || 'flowchart'}.svg`
  anchor.click()
  URL.revokeObjectURL(url)
}

watch(
  () => props.code,
  () => {
    void renderDiagram()
  },
)

watch(isExpanded, (open) => {
  if (open) void renderDiagram()
})

onMounted(() => {
  void renderDiagram()
  if (stage.value !== null) {
    detachTheme = observeThemeChange(stage.value, () => {
      void renderDiagram()
    })
  }
})

onBeforeUnmount(() => {
  isDisposed = true
  detachTheme?.()
  if (copyTimer !== null) {
    clearTimeout(copyTimer)
    copyTimer = null
  }
})
</script>

<template>
  <DtCard
    padding="none"
    class="ai-diagram"
    :class="{ 'ai-diagram--compact': compact }"
    data-test="ai-mermaid-diagram"
  >
    <header class="ai-diagram__bar">
      <span class="ai-diagram__title" :title="title">
        <DtIcon name="workflow" :size="14" />
        <span>{{ title }}</span>
      </span>
      <div class="ai-diagram__actions">
        <DtButton
          v-if="!showSource"
          variant="ghost"
          intent="neutral"
          size="xs"
          icon="zoom-out"
          aria-label="缩小流程图"
          title="缩小"
          :disabled="zoom <= MIN_ZOOM"
          @click="zoomOut"
        />
        <span v-if="!showSource" class="ai-diagram__zoom">{{
          zoomPercent
        }}</span>
        <DtButton
          v-if="!showSource"
          variant="ghost"
          intent="neutral"
          size="xs"
          icon="zoom-in"
          aria-label="放大流程图"
          title="放大"
          :disabled="zoom >= MAX_ZOOM"
          @click="zoomIn"
        />
        <DtButton
          v-if="!showSource && zoom !== 1"
          variant="ghost"
          intent="neutral"
          size="xs"
          icon="focus"
          aria-label="重置缩放"
          title="重置缩放"
          @click="resetZoom"
        />
        <DtButton
          variant="ghost"
          intent="neutral"
          size="xs"
          icon="eye"
          :aria-label="showSource ? '查看图形' : '查看源码'"
          :title="showSource ? '查看图形' : '查看 Mermaid 源码'"
          @click="showSource = !showSource"
        />
        <DtButton
          variant="ghost"
          intent="neutral"
          size="xs"
          :icon="isCopied ? 'check' : 'copy'"
          :aria-label="isCopied ? '已复制源码' : '复制源码'"
          :title="isCopied ? '已复制' : '复制 Mermaid 源码'"
          @click="() => void copySource()"
        />
        <DtButton
          variant="ghost"
          intent="neutral"
          size="xs"
          icon="download"
          aria-label="导出 SVG"
          title="导出 SVG"
          :disabled="svgMarkup === ''"
          @click="downloadSvg"
        />
        <DtButton
          variant="ghost"
          intent="neutral"
          size="xs"
          icon="maximize"
          aria-label="全屏预览"
          title="放大查看"
          :disabled="renderError !== ''"
          @click="isExpanded = true"
        />
      </div>
    </header>

    <div v-if="renderError !== ''" class="ai-diagram__fallback">
      <DtNotice intent="warning">{{ renderError }}</DtNotice>
      <pre class="ai-diagram__code"><code>{{ code }}</code></pre>
    </div>

    <pre
      v-else-if="showSource"
      class="ai-diagram__code"
    ><code>{{ code }}</code></pre>

    <div
      v-show="renderError === '' && !showSource"
      class="ai-diagram__viewport"
    >
      <div v-if="isRendering" class="ai-diagram__loading">
        <DtSpinner :size="16" label="正在渲染流程图" />
        <span>正在渲染流程图…</span>
      </div>
      <div
        ref="stage"
        class="ai-diagram__stage"
        :style="{ transform: `scale(${zoom})` }"
        role="img"
        :aria-label="title"
      />
    </div>

    <DtModal
      v-model="isExpanded"
      :title="props.title ?? '流程图'"
      width="min(72rem, 92vw)"
    >
      <div class="ai-diagram__modal-body">
        <div ref="modalStage" class="ai-diagram__modal-stage" />
      </div>
    </DtModal>
  </DtCard>
</template>

<style scoped lang="scss">
.ai-diagram {
  width: 100%;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  background: var(--surface-panel);
}

.ai-diagram__bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  padding: 0.4375rem 0.75rem;
  border-bottom: 1px solid var(--border-subtle);
  background: rgba(var(--neutral-fg-rgb), 0.025);
}

.ai-diagram__title {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
  min-width: 0;
  color: var(--text-title);
  font-size: var(--font-size-compact);
  font-weight: 600;

  > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}

.ai-diagram__actions {
  display: inline-flex;
  align-items: center;
  gap: 0.125rem;
  flex-shrink: 0;
}

.ai-diagram__zoom {
  min-width: 2.5rem;
  text-align: center;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-variant-numeric: tabular-nums;
}

.ai-diagram__viewport {
  position: relative;
  min-height: 10rem;
  max-height: 28rem;
  overflow: auto;
  padding: 0.875rem;
  background: var(--surface-sunken);
}

.ai-diagram--compact .ai-diagram__viewport {
  max-height: 24rem;
}

.ai-diagram__loading {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 0.5rem;
  min-height: 8rem;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.ai-diagram__stage {
  display: flex;
  justify-content: center;
  transform-origin: top center;

  :deep(svg) {
    max-width: 100%;
    height: auto;
  }
}

.ai-diagram__fallback {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.75rem;
}

.ai-diagram__code {
  margin: 0;
  padding: 0.75rem;
  overflow-x: auto;
  background: var(--surface-sunken);
  color: var(--text-primary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.55;
}

.ai-diagram__modal-body {
  max-height: 72vh;
  overflow: auto;
  padding: 0.75rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}

.ai-diagram__modal-stage {
  display: flex;
  justify-content: center;

  :deep(svg) {
    max-width: 100%;
    height: auto;
  }
}
</style>
