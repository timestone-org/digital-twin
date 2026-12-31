<script setup lang="ts">
/** @fileoverview 报告正文编辑器，支持结构化业务节点、图片上传与自适应纸面缩放。 */
import {
  nextTick,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  ref,
  shallowRef,
  toRaw,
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
import {
  documentFrom,
  sameCanonicalDocument,
} from '../../scripts/reportDocument'

/** 数据源列目录只读视图。 */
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

/** 响应节点编辑事件并打开配置弹窗。 @param event 节点编辑自定义事件 */
function editNode(event: Event): void {
  if (props.disabled || !(event instanceof CustomEvent)) return
  const detail: unknown = event.detail
  if (!isRecord(detail) || typeof detail['apply'] !== 'function') return
  editingNode.value = documentFrom(detail['node'])
  applyNode = detail['apply'] as (attrs: Record<string, unknown>) => boolean
  isEditingNode.value = true
}

/** 将编辑后的节点属性写回正文。 @param node 更新后的节点数据 */
function updateNode(node: ReportDocument): void {
  if (!props.disabled) applyNode?.(node.attrs ?? {})
}

let emittedDoc: ReportDocument | null = null
let pendingPage: ReportPage | null = null
let syncDepth = 0

const DEFAULT_MARGIN_CM = { top: 2.54, bottom: 2.54, left: 3.18, right: 3.18 } // 默认页边距（厘米）
// 默认水印配置
const DEFAULT_WATERMARK = {
  alpha: 0.1,
  fontFamily: 'SimSun',
  fontSize: 16,
  fontWeight: 'normal',
  text: '',
  type: 'spacious',
}
const PAPER_INK_VARIABLE = '--fx-const-ink' // 纸面水印墨色变量名
const UMO_WATERMARK_MAX_LENGTH = 30 // 纸面水印最大字符数
const PX_PER_CM = 96 / 2.54 // 厘米转像素系数

/** 判断值是否为普通记录对象。 @param value 待检测值 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** 转换报告文档节点为编辑器可识别结构。 @param node 报告文档节点 */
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

/** 合并并向外发出页面配置变更。 @param patch 局部页面配置 */
function patchPage(patch: Partial<ReportPage>): void {
  if (syncDepth > 0) return
  const base = pendingPage ?? props.page
  const next = { ...base, ...patch }
  if (JSON.stringify(next) === JSON.stringify(base)) return
  pendingPage = next
  emit('update:page', next)
}

/** 判断数值是否落在闭区间内。 @param value 待检测数值 @param range 允许范围 */
function inRange(value: number, range: { min: number; max: number }): boolean {
  return Number.isFinite(value) && value >= range.min && value <= range.max
}

/** 页面与水印控制接口。 */
interface UmoPageApi {
  setPage: (options: Record<string, unknown>) => void
  setWatermark: (options: Record<string, unknown>) => void
  getPage?: () => {
    size?: { label: string; width: number; height: number }
    zoomLevel?: number
    autoWidth?: boolean
  }
}

/** 检查编辑器实例是否提供页面控制接口。 @param value 待检测实例 */
function hasPageApi(value: unknown): value is UmoPageApi {
  return (
    isRecord(value) &&
    typeof value['setPage'] === 'function' &&
    typeof value['setWatermark'] === 'function'
  )
}

/** 将纸张尺寸、方向与边距同步到编辑器。 @param editor 编辑器页面接口 @param page 页面配置 */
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

/** 根据容器宽度自适应调整纸面缩放比例。 */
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

/** 将完整页面版式与水印应用到编辑器。 @param page 页面配置 */
function pushPageToUmo(page: ReportPage): void {
  const editor: unknown = editorRef.value
  if (!hasPageApi(editor)) return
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

// 监听外部页面配置变化并同步到纸面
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

/** 从变更事件负载中提取指定键值。 @param payload 事件负载 @param key 字段键 */
function changedValue(payload: unknown, key: string): unknown {
  return isRecord(payload) ? payload[key] : undefined
}

/** 处理纸张尺寸变更事件并回写配置。 @param payload 尺寸变更负载 */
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

/** 处理纸张方向变更事件并更新缩放。 @param payload 方向变更负载 */
function onPageOrientation(payload: unknown): void {
  const orientation = changedValue(payload, 'pageOrientation')
  if (orientation === 'portrait' || orientation === 'landscape') {
    patchPage({ orientation })
    fitPaperZoom()
  }
}

/** 处理页边距变更事件并回写配置。 @param payload 边距变更负载 */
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

/** 处理水印变更事件并回写配置。 @param payload 水印变更负载 */
function onPageWatermark(payload: unknown): void {
  const watermark = changedValue(payload, 'pageWatermark')
  if (!isRecord(watermark)) return
  const text =
    typeof watermark['text'] === 'string' ? watermark['text'].trim() : ''
  const current = (pendingPage ?? props.page).watermark
  if (!text) {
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
  patchPage({
    watermark: {
      ...(current ?? {}),
      text,
      ...(clampedFontPt === undefined ? {} : { font_size_pt: clampedFontPt }),
    },
  })
}

/** 构造编辑器可用的水印参数对象。 @param page 页面配置 */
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

/** 沿用报告保存回调处理编辑器内的保存快捷键。 @param event 键盘事件 */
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

/** 构建编辑器初始可选纸张尺寸列表。 */
function initialPageSizes() {
  const preferred =
    props.page.size && props.page.size !== 'custom' ? props.page.size : 'A4'
  return UMO_PAGE_SIZES.map((item) => ({
    ...item,
    default: item.label === preferred,
  }))
}

/** 构建编辑器初始化配置选项。 */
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
    toolbar: {
      showSaveLabel: false,
      menus: ['base', 'insert', 'table', 'tools', 'page', 'view'],
    },
  }
}

const options = initialOptions()

/** 编辑器创建完成后绑定更新监听并初始化缩放。 @param payload 创建事件负载 */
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

/** 处理正文变更事件并同步文档草稿。 */
function onDocumentUpdate({
  transaction,
  appendedTransactions,
}: EditorEvents['update']): void {
  if (
    !transaction.docChanged &&
    !appendedTransactions.some((item) => item.docChanged)
  )
    return
  const json = editorRef.value?.getJSON()
  if (!json) return
  const document = documentFrom(json)
  if (sameCanonicalDocument(document, toRaw(props.modelValue))) return
  emittedDoc = document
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
    if (document === emittedDoc || toRaw(document) === emittedDoc) {
      emittedDoc = null
      return
    }
    emittedDoc = null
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

/** 绑定主题与容器尺寸监听。 */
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

/** 解除主题与容器尺寸监听。 */
function detachObservers(): void {
  releaseUmoTheme(themeOwner)
  resizeObserver?.disconnect()
  resizeObserver = null
}

/** 根据挂载与页面激活状态同步监听。 */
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
/** 生成插入业务节点的唯一标识。 */
function nextNodeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    return crypto.randomUUID()
  insertedNodeSeq += 1
  return `node-${insertedNodeSeq}`
}

/** 向当前光标位置插入指定文档节点。 @param node 待插入节点 */
function insert(node: ReportDocument): boolean {
  const current = tiptap.value
  if (current === null) return false
  const withId: ReportDocument =
    BUSINESS_NODE_TYPES.has(node.type) && !node.attrs?.['node_id']
      ? { ...node, attrs: { ...(node.attrs ?? {}), node_id: nextNodeId() } }
      : node
  return current.chain().focus().insertContent(editorDocument(withId)).run()
}

/** 在当前位置插入分页符。 */
function insertPageBreak(): boolean {
  return insert({ type: 'pageBreak' })
}

/** 在当前位置插入目录块。 */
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
