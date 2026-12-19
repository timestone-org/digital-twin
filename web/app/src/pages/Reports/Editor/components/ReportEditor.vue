<script setup lang="ts">
/** @fileoverview Umo Editor 报告正文壳，保留结构化业务节点、离线字体、图片直传与自适应纸面缩放。 */
import {
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { UmoEditor } from '@umoteam/editor'
import type {
  UmoCreatedPayload,
  UmoEditorInstance,
  UmoEditorOptions,
} from '@umoteam/editor'
import type { Editor as TiptapEditor, EditorEvents } from '@tiptap/core'
import '@umoteam/editor/style'
import type {
  ReportBody,
  ReportDocument,
  ReportMetric,
  ReportPage,
} from '@dt/contracts'
import { uploadReportAsset } from '@/api/reports'
import { useWorkspacePage } from '@/features/workspace/context'
import { UMO_ASSETS_DIR } from '../../../../../umoAssets.shared'
import { createBusinessExtensions } from '../scripts/businessNodes'
import { reportTypography } from '../scripts/reportTypography'
import {
  BUSINESS_NODE_TYPES,
  createPreviewStore,
  previewSignatures,
  type DocumentPreview,
} from '../scripts/documentPreview'
import {
  escapeUmoDocumentTitle,
  matchPresetPageSize,
  resolvePaperWidthCm,
  UMO_DISABLED_EXTENSIONS,
  UMO_FONTS,
  UMO_LINE_HEIGHTS,
  UMO_PAGE_SIZES,
} from '../scripts/umoConfig'
import {
  MARGIN_RANGE,
  PAPER_HEIGHT_RANGE,
  PAPER_WIDTH_RANGE,
  WATERMARK_FONT_RANGE,
  marginsFitPaperError,
} from '../scripts/pageForm'
import { acquireUmoTheme, releaseUmoTheme } from '../scripts/umoTheme'
import { useReportAssetHydrator } from '../scripts/useReportAssetHydrator'
import type { SourceColumn } from '../scripts/useReportSources'
import NodeDialog from './NodeDialog.vue'
import ReportPaperTheme from './ReportPaperTheme.vue'
import { canonicalDocument, documentFrom } from '../../scripts/reportDocument'

interface SourceCatalogView {
  columnsOf: (source: string) => SourceColumn[]
  labelOf: (source: string) => string
}

const props = withDefaults(
  defineProps<{
    modelValue: ReportDocument
    disabled?: boolean
    page?: ReportPage
    metrics?: ReportMetric[]
    title?: string
    saveDocument?: () => Promise<boolean>
    documentPreview?: DocumentPreview | null
    apiSources?: NonNullable<ReportBody['api_sources']>
    collectSources?: NonNullable<ReportBody['collect_sources']>
    period?: string
    sourceCatalog?: SourceCatalogView | null
  }>(),
  {
    disabled: false,
    page: () => ({}),
    title: '',
    metrics: () => [],
    documentPreview: null,
    apiSources: () => [],
    collectSources: () => [],
    period: '',
    sourceCatalog: null,
  },
)

const emit = defineEmits<{
  'update:modelValue': [value: ReportDocument]
  'update:page': [value: ReportPage]
}>()

const containerRef = ref<HTMLElement | null>(null)
const editorRef = ref<UmoEditorInstance | null>(null)
const previewStore = createPreviewStore()
const tiptap = shallowRef<TiptapEditor | null>(null)
const editingNode = ref<ReportDocument | null>(null)
const isEditingNode = ref(false)
let applyNode: ((attrs: Record<string, unknown>) => boolean) | null = null
const assetHydrator = useReportAssetHydrator(containerRef)

function editNode(event: Event): void {
  if (props.disabled || !(event instanceof CustomEvent)) return
  const detail: unknown = event.detail
  if (!isRecord(detail) || typeof detail['apply'] !== 'function') return
  editingNode.value = documentFrom(detail['node'])
  applyNode = detail['apply'] as (attrs: Record<string, unknown>) => boolean
  isEditingNode.value = true
}

function updateNode(node: ReportDocument): void {
  if (!props.disabled) applyNode?.(node.attrs ?? {})
}

let emitted = ''
let pendingPage: ReportPage | null = null
let syncDepth = 0

const DEFAULT_MARGIN_CM = { top: 2.54, bottom: 2.54, left: 3.18, right: 3.18 }
const DEFAULT_WATERMARK = {
  alpha: 0.1,
  fontFamily: 'SimSun',
  fontSize: 16,
  fontWeight: 'normal',
  text: '',
  type: 'spacious',
}
const PAPER_INK_VARIABLE = '--fx-const-ink'
// ⚠ Umo 的 setWatermark 超过 30 字会抛错；长水印仅进 Word，纸面清空旧水印避免残留。
const UMO_WATERMARK_MAX_LENGTH = 30
const PX_PER_CM = 96 / 2.54

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function editorDocument(node: ReportDocument): Record<string, unknown> {
  return {
    type: node.type,
    ...(node.text !== null && node.text !== undefined
      ? { text: node.text }
      : {}),
    ...(node.attrs ? { attrs: node.attrs } : {}),
    ...(node.marks ? { marks: node.marks.map(editorDocument) } : {}),
    ...(node.content ? { content: node.content.map(editorDocument) } : {}),
  }
}

function patchPage(patch: Partial<ReportPage>): void {
  if (syncDepth > 0) return
  const base = pendingPage ?? props.page
  const next = { ...base, ...patch }
  if (JSON.stringify(next) === JSON.stringify(base)) return
  pendingPage = next
  emit('update:page', next)
}

function inRange(value: number, range: { min: number; max: number }): boolean {
  return Number.isFinite(value) && value >= range.min && value <= range.max
}

/** Umo 实例上推页面设置的方法；运行时检查后再调用。 */
interface UmoPageApi {
  setPage: (options: Record<string, unknown>) => void
  setWatermark: (options: Record<string, unknown>) => void
  getPage?: () => {
    size?: { label: string; width: number; height: number }
    zoomLevel?: number
    autoWidth?: boolean
  }
}

function hasPageApi(value: unknown): value is UmoPageApi {
  return (
    isRecord(value) &&
    typeof value['setPage'] === 'function' &&
    typeof value['setWatermark'] === 'function'
  )
}

function syncPaperSizeToUmo(editor: UmoPageApi, page: ReportPage): void {
  const payload: Record<string, unknown> = {
    orientation: page.orientation ?? 'portrait',
    margin: { ...DEFAULT_MARGIN_CM, ...page.margins_cm },
  }
  if (page.size && page.size !== 'custom') {
    payload['size'] = page.size
  }
  editor.setPage(payload)
  if (
    page.size === 'custom' &&
    typeof page.width_cm === 'number' &&
    typeof page.height_cm === 'number'
  ) {
    const runtime = editor.getPage?.()
    if (runtime) {
      runtime.size = {
        label: '自定义',
        width: page.width_cm,
        height: page.height_cm,
      }
    }
  }
}

function fitPaperZoom(): void {
  const host = containerRef.value
  const editor: unknown = editorRef.value
  if (!host || !hasPageApi(editor) || !editor.getPage) return
  const runtime = editor.getPage()
  if (!runtime || typeof runtime.zoomLevel !== 'number') return
  const hostWidth = host.clientWidth
  if (hostWidth <= 0) return
  const paperWidthPx = resolvePaperWidthCm(props.page) * PX_PER_CM
  const available = hostWidth - 56
  if (available < paperWidthPx) {
    const fitted = Math.max(
      45,
      Math.min(100, Math.floor((available / paperWidthPx) * 100)),
    )
    runtime.zoomLevel = fitted
    runtime.autoWidth = true
  } else if (runtime.autoWidth) {
    runtime.zoomLevel = 100
    runtime.autoWidth = false
  }
}

function pushPageToUmo(page: ReportPage): void {
  const editor: unknown = editorRef.value
  if (!hasPageApi(editor)) return
  // ⚠ Umo 内部用 Vue watch 异步派发 changed:page* 事件，需延迟到 nextTick 之后再放开回写。
  syncDepth += 1
  try {
    syncPaperSizeToUmo(editor, page)
    const text = page.watermark?.text ?? ''
    if (text.length > UMO_WATERMARK_MAX_LENGTH) {
      editor.setWatermark({ ...DEFAULT_WATERMARK, text: '' })
    } else {
      editor.setWatermark(umoWatermark(page))
    }
    fitPaperZoom()
  } finally {
    void nextTick(() => {
      syncDepth = Math.max(0, syncDepth - 1)
    })
  }
}

// ⚠ 页面设置弹窗与助手改的是 props.page，Umo 只在挂载时读一次：同步推给纸面并重算占位拥挤度。
watch(
  () => props.page,
  (page) => {
    const isEcho =
      pendingPage !== null &&
      JSON.stringify(page) === JSON.stringify(pendingPage)
    pendingPage = null
    previewStore.refresh()
    if (isEcho) return
    pushPageToUmo(page)
  },
)

function changedValue(payload: unknown, key: string): unknown {
  return isRecord(payload) ? payload[key] : undefined
}

function onPageSize(payload: unknown): void {
  const size = changedValue(payload, 'pageSize')
  if (!isRecord(size)) return
  const width = size['width']
  const height = size['height']
  if (typeof width !== 'number' || typeof height !== 'number') return
  if (
    !inRange(width, PAPER_WIDTH_RANGE) ||
    !inRange(height, PAPER_HEIGHT_RANGE)
  )
    return
  const preset = matchPresetPageSize(width, height)
  const current = pendingPage ?? props.page
  const currentSize = current.size ?? 'A4'
  if (preset !== 'custom' && currentSize === preset) return
  if (
    preset === 'custom' &&
    currentSize === 'custom' &&
    current.width_cm === width &&
    current.height_cm === height
  )
    return
  patchPage({ size: preset, width_cm: width, height_cm: height })
}

function onPageOrientation(payload: unknown): void {
  const orientation = changedValue(payload, 'pageOrientation')
  if (orientation === 'portrait' || orientation === 'landscape') {
    patchPage({ orientation })
    fitPaperZoom()
  }
}

function onPageMargin(payload: unknown): void {
  const margin = changedValue(payload, 'pageMargin')
  if (!isRecord(margin)) return
  const { top, bottom, left, right } = margin
  if (
    typeof top !== 'number' ||
    typeof bottom !== 'number' ||
    typeof left !== 'number' ||
    typeof right !== 'number'
  )
    return
  const nextMargins = { top, bottom, left, right }
  if (
    !Object.values(nextMargins).every((value) => inRange(value, MARGIN_RANGE))
  )
    return
  const current = pendingPage ?? props.page
  if (
    marginsFitPaperError(
      current.size ?? 'A4',
      current.orientation === 'landscape' ? 'landscape' : 'portrait',
      current.width_cm ?? 21,
      current.height_cm ?? 29.7,
      nextMargins,
    ) !== ''
  )
    return
  patchPage({ margins_cm: nextMargins })
}

function onPageWatermark(payload: unknown): void {
  const watermark = changedValue(payload, 'pageWatermark')
  if (!isRecord(watermark)) return
  const text =
    typeof watermark['text'] === 'string' ? watermark['text'].trim() : ''
  const current = (pendingPage ?? props.page).watermark
  if (!text) {
    // ⚠ 超过 Umo 上限的长水印仅用于 Word，纸面清空回流绝不能抹掉原配置。
    if ((current?.text ?? '').length > UMO_WATERMARK_MAX_LENGTH) return
    patchPage({ watermark: null })
    return
  }
  const fontSize = watermark['fontSize']
  if (
    text === current?.text &&
    fontSize === umoWatermark(props.page)['fontSize']
  )
    return
  const clampedFontPt =
    typeof fontSize === 'number' && Number.isFinite(fontSize)
      ? Math.min(
          WATERMARK_FONT_RANGE.max,
          Math.max(
            WATERMARK_FONT_RANGE.min,
            Math.round(fontSize * 0.75 * 100) / 100,
          ),
        )
      : undefined
  // ⚠ Umo 不接旋转角；该字段只供服务端 Word 生成，回写时必须保留。
  patchPage({
    watermark: {
      ...(current ?? {}),
      text,
      ...(clampedFontPt === undefined ? {} : { font_size_pt: clampedFontPt }),
    },
  })
}

function umoWatermark(page: ReportPage): Record<string, unknown> {
  const watermark = page.watermark
  const rawText = watermark?.text ?? ''
  const visibleText = rawText.length <= UMO_WATERMARK_MAX_LENGTH ? rawText : ''
  return {
    ...DEFAULT_WATERMARK,
    fontColor:
      getComputedStyle(document.documentElement)
        .getPropertyValue(PAPER_INK_VARIABLE)
        .trim() || `var(${PAPER_INK_VARIABLE})`,
    ...(visibleText ? { text: visibleText } : {}),
    ...(watermark?.font_size_pt
      ? { fontSize: Math.round((watermark.font_size_pt / 0.75) * 100) / 100 }
      : {}),
  }
}

/** 沿用报告保存回调处理编辑器内的 Ctrl/⌘+S。 */
function onSaveShortcut(event: KeyboardEvent): void {
  if (
    !(event.ctrlKey || event.metaKey) ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing ||
    event.key.toLowerCase() !== 's' ||
    !props.saveDocument
  )
    return
  event.preventDefault()
  event.stopPropagation()
  if (!props.disabled && !event.repeat) void props.saveDocument()
}

function initialPageSizes() {
  const preferred =
    props.page.size && props.page.size !== 'custom' ? props.page.size : 'A4'
  return UMO_PAGE_SIZES.map((item) => ({
    ...item,
    default: item.label === preferred,
  }))
}

function initialOptions(): UmoEditorOptions {
  return {
    cdnUrl: `${import.meta.env.BASE_URL}${UMO_ASSETS_DIR}`.replace(/\/+$/, ''),
    dicts: {
      fonts: UMO_FONTS,
      lineHeights: UMO_LINE_HEIGHTS,
      pageSizes: initialPageSizes(),
    },
    disableExtensions: UMO_DISABLED_EXTENSIONS,
    document: {
      autoSave: { enabled: false },
      content: editorDocument(props.modelValue),
      placeholder:
        '请输入报告正文。可从上方快捷栏插入采集/接口图表、表格、指标、分页符与目录。',
      readOnly: props.disabled,
      title: escapeUmoDocumentTitle(props.title),
    },
    extensions: [
      ...createBusinessExtensions(previewStore, {
        page: () => props.page,
        columnsOf: (source) => props.sourceCatalog?.columnsOf(source) ?? [],
        labelOf: (source) => props.sourceCatalog?.labelOf(source) ?? source,
      }),
      reportTypography,
    ],
    locale: 'zh-CN',
    onFileUpload: async (file: File) => {
      const uploaded = await uploadReportAsset(file)
      assetHydrator.cacheFile(uploaded.url, file)
      return { id: uploaded.asset_key, url: uploaded.url }
    },
    onFileDelete: () => undefined,
    onSave: async () => {
      if (!props.saveDocument) {
        return {
          status: 'error',
          message: '保存功能暂不可用',
          showMessage: true,
        }
      }
      return {
        status: (await props.saveDocument()) ? 'success' : 'error',
        showMessage: false,
      }
    },
    page: {
      defaultMargin: { ...DEFAULT_MARGIN_CM, ...props.page.margins_cm },
      defaultOrientation: props.page.orientation ?? 'portrait',
      watermark: umoWatermark(props.page),
    },
    // ⚠ 保存状态由报告页显示，Umo 随标签一并关闭了内置保存快捷键。
    toolbar: {
      showSaveLabel: false,
      menus: ['base', 'insert', 'table', 'tools', 'page', 'view'],
    },
  }
}

const options = initialOptions()

function onCreated(payload: UmoCreatedPayload | undefined): void {
  tiptap.value?.off('update', onDocumentUpdate)
  tiptap.value = payload?.editor ?? null
  tiptap.value?.on('update', onDocumentUpdate)
  if (props.page.size && props.page.size !== 'A4') {
    pushPageToUmo(props.page)
  } else {
    fitPaperZoom()
  }
  assetHydrator.scan()
}

function onDocumentUpdate({
  transaction,
  appendedTransactions,
}: EditorEvents['update']): void {
  // Tiptap 切换只读也会发 update，只有正文事务可以回写草稿。
  if (
    !transaction.docChanged &&
    !appendedTransactions.some((item) => item.docChanged)
  )
    return
  const json = editorRef.value?.getJSON()
  if (!json) return
  const document = documentFrom(json)
  if (canonicalDocument(document) === canonicalDocument(props.modelValue))
    return
  emitted = JSON.stringify(document)
  emit('update:modelValue', document)
  previewStore.refresh()
  assetHydrator.scan()
}

watch(
  () => props.documentPreview,
  (value) => previewStore.set(value),
  { immediate: true },
)

watch(
  () => [props.apiSources, props.collectSources],
  () => previewStore.refresh(),
)

/** 编辑器当前正文的业务节点指纹，试算发起时记下。 */
function signatures(): Record<string, string> {
  const json = editorRef.value?.getJSON()
  return json ? previewSignatures(documentFrom(json)) : {}
}

/** 编辑器当前正文的最新文档快照，供按 `node_id` 建立试算索引。 */
function snapshot(): ReportDocument {
  const json = editorRef.value?.getJSON()
  return json ? documentFrom(json) : props.modelValue
}

watch(
  () => props.modelValue,
  (document) => {
    const serialized = JSON.stringify(document)
    if (serialized === emitted) {
      emitted = ''
      return
    }
    emitted = ''
    if (!editorRef.value) return
    editorRef.value.setContent(editorDocument(document))
    assetHydrator.scan()
  },
)

watch(
  () => props.disabled,
  (disabled) => editorRef.value?.setReadOnly?.(disabled),
)

const workspacePage = useWorkspacePage()
const themeOwner = Symbol('report-editor-theme')
let resizeObserver: ResizeObserver | null = null
let isMounted = false
let isDeactivated = false

function attachObservers(): void {
  acquireUmoTheme(themeOwner)
  if (
    !resizeObserver &&
    containerRef.value &&
    typeof ResizeObserver !== 'undefined'
  ) {
    resizeObserver = new ResizeObserver(() => fitPaperZoom())
    resizeObserver.observe(containerRef.value)
  }
}

function detachObservers(): void {
  releaseUmoTheme(themeOwner)
  resizeObserver?.disconnect()
  resizeObserver = null
}

function syncObserverState(): void {
  const active =
    isMounted && !isDeactivated && workspacePage?.active.value !== false
  if (active) attachObservers()
  else detachObservers()
}

watch(() => workspacePage?.active.value, syncObserverState)

onMounted(() => {
  isMounted = true
  syncObserverState()
  assetHydrator.start()
})

onActivated(() => {
  isDeactivated = false
  syncObserverState()
})

onDeactivated(() => {
  isDeactivated = true
  detachObservers()
})

onBeforeUnmount(() => {
  isMounted = false
  tiptap.value?.off('update', onDocumentUpdate)
  detachObservers()
  assetHydrator.stop()
})

let insertedNodeSeq = 0
function nextNodeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID()
  insertedNodeSeq += 1
  return `node-${insertedNodeSeq}`
}

function insert(node: ReportDocument): boolean {
  const current = tiptap.value
  if (current === null) return false
  const withId: ReportDocument =
    BUSINESS_NODE_TYPES.has(node.type) && !node.attrs?.['node_id']
      ? { ...node, attrs: { ...(node.attrs ?? {}), node_id: nextNodeId() } }
      : node
  return current.chain().focus().insertContent(editorDocument(withId)).run()
}

function insertPageBreak(): boolean {
  return insert({ type: 'pageBreak' })
}

function insertToc(): boolean {
  return insert({ type: 'toc' })
}

defineExpose({ insert, insertPageBreak, insertToc, signatures, snapshot })
</script>

<template>
  <div ref="containerRef" class="h-full min-h-0">
    <ReportPaperTheme
      :page="props.page"
      :period="props.period"
      @keydown.capture="onSaveShortcut"
      @report-node-edit="editNode"
    >
      <NodeDialog
        v-model="isEditingNode"
        :node="editingNode"
        :metrics="props.metrics"
        :api-sources="props.apiSources"
        :collect-sources="props.collectSources"
        @insert="updateNode"
      />
      <UmoEditor
        ref="editorRef"
        v-bind="options"
        @created="onCreated"
        @changed:page-size="onPageSize"
        @changed:page-orientation="onPageOrientation"
        @changed:page-margin="onPageMargin"
        @changed:page-watermark="onPageWatermark"
      />
    </ReportPaperTheme>
  </div>
</template>
