<script setup lang="ts">
/** @fileoverview PDF 文档原件预览组件，支持按可见区域懒渲染、初始页定位与离屏画布回收。 */
import { nextTick, onUnmounted, ref, shallowRef, watch } from 'vue'
import * as pdfjs from 'pdfjs-dist'
import type { PDFDocumentLoadingTask, PDFDocumentProxy } from 'pdfjs-dist'
import type { RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'

import { DtSpinner } from '@dt/ui'

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl

const props = defineProps<{ blob: Blob; initialPage?: number }>()

const MAX_PIXEL_RATIO = 2 // 画布像素倍率上限
const PRERENDER_MARGIN = '400px' // 提前渲染边距
const RETAIN_MARGIN = '300%' // 离屏保留边距
const FALLBACK_WIDTH = 900 // 容器未测量时的兜底宽度

const host = ref<HTMLElement | null>(null)
const pageNumbers = ref<number[]>([])
const ratio = ref(1)
const isLoading = ref(true)
const failure = ref('')

const opened = shallowRef<PDFDocumentProxy | null>(null)
let task: PDFDocumentLoadingTask | null = null
const drawn = new Map<number, object>()
const running = new Map<number, RenderTask>()
let watcher: IntersectionObserver | null = null
let evictor: IntersectionObserver | null = null

/** 释放文档实例、可见性观察器与在途渲染任务。 */
function release(): void {
  watcher?.disconnect()
  watcher = null
  evictor?.disconnect()
  evictor = null
  for (const one of running.values()) one.cancel()
  running.clear()
  void task?.destroy().catch(() => undefined)
  task = null
  opened.value = null
  drawn.clear()
}

/**
 * 加载 PDF 文档元数据并初始化页占位与可见性观察。
 * @param blob 待预览的 PDF 内容
 * @param _previous 上一次的 PDF 内容
 * @param onCleanup 注册切换或卸载时的清理回调
 */
async function load(
  blob: Blob,
  _previous: Blob | undefined,
  onCleanup: (cleanup: () => void) => void,
): Promise<void> {
  let active = true
  onCleanup(() => {
    active = false
  })
  release()
  isLoading.value = true
  failure.value = ''
  pageNumbers.value = []
  try {
    const data = await blob.arrayBuffer()
    if (!active) return
    const opening = pdfjs.getDocument({ data })
    task = opening
    const made = await opening.promise
    if (!active) return
    const first = await made.getPage(1)
    if (!active) return
    opened.value = made
    const size = first.getViewport({ scale: 1 })
    ratio.value = size.width / size.height
    pageNumbers.value = Array.from(
      { length: made.numPages },
      (_unused, at) => at + 1,
    )
    isLoading.value = false
    await nextTick()
    if (active) observePages()
  } catch {
    if (active) {
      failure.value = 'PDF 预览失败。请下载原件后使用 PDF 阅读器查看。'
    }
  } finally {
    if (active) isLoading.value = false
  }
}

/** 定位初始页并启动页面可见性与回收观察。 */
function observePages(): void {
  if (host.value === null) return
  const root = host.value
  if (props.initialPage !== undefined) {
    const target = root.querySelector<HTMLElement>(
      `[data-page="${props.initialPage}"]`,
    )
    if (target !== null) root.scrollTop = target.offsetTop
  }
  const away = new IntersectionObserver(onAway, {
    root,
    rootMargin: RETAIN_MARGIN,
  })
  const made = new IntersectionObserver(onVisible, {
    root,
    rootMargin: PRERENDER_MARGIN,
  })
  for (const box of Array.from(root.querySelectorAll('[data-page]'))) {
    away.observe(box)
    made.observe(box)
  }
  evictor = away
  watcher = made
}

/**
 * 触发进入预渲染区域页面的绘制。
 * @param entries 可见性观察回调条目
 */
function onVisible(entries: readonly IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    if (!entry.isIntersecting) continue
    void draw(entry.target)
  }
}

/**
 * 回收离开保留区域页面的画布资源。
 * @param entries 可见性观察回调条目
 */
function onAway(entries: readonly IntersectionObserverEntry[]): void {
  for (const entry of entries) {
    if (!entry.isIntersecting) evict(entry.target)
  }
}

/**
 * 取消指定页在途绘制并释放其画布资源。
 * @param box 页面占位元素
 */
function evict(box: Element): void {
  const at = Number(box.getAttribute('data-page'))
  if (!drawn.has(at)) return
  running.get(at)?.cancel()
  running.delete(at)
  drawn.delete(at)
  const canvas = box.querySelector('canvas')
  if (canvas === null) return
  canvas.width = 0
  canvas.height = 0
}

/**
 * 将指定页内容绘制到对应画布。
 * @param box 页面占位元素
 */
async function draw(box: Element): Promise<void> {
  const made = opened.value
  const at = Number(box.getAttribute('data-page'))
  const canvas = box.querySelector('canvas')
  if (made === null || !Number.isFinite(at) || canvas === null) return
  if (drawn.has(at)) return
  const mark = {}
  drawn.set(at, mark)
  const page = await made.getPage(at).catch(() => null)
  if (drawn.get(at) !== mark) return
  if (page === null) {
    drawn.delete(at)
    return
  }
  const scale = scaleFor(page.getViewport({ scale: 1 }).width)
  const viewport = page.getViewport({ scale })
  canvas.width = Math.floor(viewport.width)
  canvas.height = Math.floor(viewport.height)
  const drawing = page.render({ canvas, viewport })
  running.set(at, drawing)
  await drawing.promise.catch(() => undefined)
  if (running.get(at) === drawing) running.delete(at)
}

/**
 * 计算指定基础宽度页面在当前容器下的绘制倍率。
 * @param baseWidth 页面原始宽度
 */
function scaleFor(baseWidth: number): number {
  const width = host.value?.clientWidth ?? FALLBACK_WIDTH
  const ratioOfScreen = Math.min(window.devicePixelRatio, MAX_PIXEL_RATIO)
  return ((width > 0 ? width : FALLBACK_WIDTH) / baseWidth) * ratioOfScreen
}

watch(() => props.blob, load, { immediate: true })
onUnmounted(release)
</script>

<template>
  <div ref="host" class="doc-pdf">
    <DtSpinner v-if="isLoading" />
    <p v-else-if="failure !== ''" class="doc-pdf__failed">{{ failure }}</p>
    <div
      v-for="at in pageNumbers"
      :key="at"
      class="doc-pdf__page"
      :data-page="at"
      :style="{ aspectRatio: String(ratio) }"
    >
      <canvas />
    </div>
  </div>
</template>

<style scoped lang="scss">
.doc-pdf {
  position: relative;
  display: flex;
  min-height: 0;
  flex: 1;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 16px;
  overflow: auto;
  background: var(--surface-sunken);

  &__failed {
    margin: auto;
    color: var(--text-secondary);
    font-size: 0.8125rem;
  }

  &__page {
    width: 100%;
    max-width: 60rem;
    flex: none;
    background: var(--fx-const-paper);
    box-shadow: var(--fx-shadow-menu);
  }

  canvas {
    display: block;
    width: 100%;
    height: 100%;
  }
}
</style>
