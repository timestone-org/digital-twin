<script setup lang="ts">
/** @fileoverview 报告模板的正文、采集/API 数据源、指标计算与试算核对工作面。 */
import {
  computed,
  defineAsyncComponent,
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  ref,
  watch,
} from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useWorkspacePage } from '@/features/workspace/context'
import { useWorkspaceGuard } from '@/features/workspace/useWorkspaceGuard'
import {
  DtButton,
  DtNotice,
  DtResizableLayout,
  DtSegmented,
  DtTag,
  useConfirm,
  useToast,
} from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  ReportBody,
  ReportDocument,
  ReportPreview,
  ReportTemplate,
} from '@dt/contracts'
import * as api from '@/api/reports'
import AiDock from '@/components/ai/AiDock.vue'
import { AppShell, PageWarning } from '@/components/layout'
import { useAuthStore } from '@/stores/auth'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAiPanel } from '@/composables/useAiPanel'
import { describeError } from '@/composables/useAsyncList'
import { nowStamp } from '@/utils/datetime'
import ApiSourcePanel from './components/ApiSourcePanel.vue'
import CollectSourcePanel from './components/CollectSourcePanel.vue'
import MetricPanel from './components/MetricPanel.vue'
import NodeDialog from './components/NodeDialog.vue'
import PageDialog from './components/PageDialog.vue'
import PreviewPanel from './components/PreviewPanel.vue'
import QuickInsertBar from './components/QuickInsertBar.vue'
import ReportEditorToolbar from './components/ReportEditorToolbar.vue'
import TemplateSettingsCard from './components/TemplateSettingsCard.vue'
import { metricRefAttrs } from './scripts/apiSourceForm'
import { createReportSurface } from './scripts/aiSurface'
import { previewByIdMap, type DocumentPreview } from './scripts/documentPreview'
import type { NodeKind } from './scripts/nodeForm'
import { useReportSources } from './scripts/useReportSources'
import { currentReportPeriod } from '../scripts/reportPeriod'
import {
  blankReport,
  reportDraft,
  reportUpdate,
} from '../scripts/reportDocument'

const ReportEditor = defineAsyncComponent(() =>
  import('./components/ReportEditor.vue').then((module) => module.default),
)

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const toast = useToast()
const template = ref<ReportTemplate | null>(null)
const draft = ref<ReportBody>(blankReport())
const period = ref('')
const isPageOpen = ref(false)
const preview = ref<ReportPreview | null>(null)
const error = ref('')
const isSaving = ref(false)
const isTrialing = ref(false)
const isNodeOpen = ref(false)
const initialNodeKind = ref<NodeKind | null>(null)
const editor = ref<{
  insert: (node: ReportDocument) => boolean
  insertPageBreak: () => boolean
  insertToc: () => boolean
  signatures: () => Record<string, string>
  snapshot: () => ReportDocument
} | null>(null)
const documentPreview = ref<DocumentPreview | null>(null)
const raced = useRacedFetch()
const periods = useRacedFetch()
const trials = useRacedFetch()
const saves = useRacedFetch()
const confirm = useConfirm()
const savedSnapshot = ref('')
const periodTimezone = ref<string | null>(null)
const periodWarning = ref('')
const canDefaultPeriod = ref(true)
const section = ref('sources')
const previewStale = ref(false)

// 报告配置分区选项
const SECTIONS = [
  { value: 'sources', label: '数据来源' },
  { value: 'metrics', label: '指标计算' },
  { value: 'check', label: '核对预览' },
  { value: 'template', label: '模板版式' },
]
const LOADING_MESSAGE = '正在加载报告模板…' // 模板加载提示文案

const sources = useReportSources(
  () => draft.value.api_sources ?? [],
  () => draft.value.collect_sources ?? [],
)
const sourceCatalog = {
  columnsOf: sources.columnsOf,
  labelOf: sources.labelOf,
}

const isBusy = computed(() => isSaving.value || isTrialing.value)
const isDirty = computed(
  () =>
    template.value !== null &&
    JSON.stringify(draft.value) !== savedSnapshot.value,
)
useUnsavedGuard(() => isDirty.value)
useWorkspaceGuard(confirmLeave)

const canEdit = computed(() => auth.can([PERMISSION_CODES.reportManage]))
const canGenerate = computed(() => auth.can([PERMISSION_CODES.reportRender]))
const id = computed(() => String(route.params['templateId'] ?? ''))

const ai = useAiPanel({
  surface: () =>
    createReportSurface({
      templateId: () => id.value,
      draft: () => draft.value,
      setDraft: (value) => {
        const next = value.granularity
        const isRegrained = next !== draft.value.granularity
        draft.value = value
        if (isRegrained && next !== undefined) changeGranularity(next)
      },
      canEdit: () => canEdit.value,
      insert: insertForAssistant,
      validate: api.validateReport,
      preview: previewForAssistant,
      showPreview: (value) => {
        showPreview(
          value,
          editor.value?.signatures() ?? {},
          editor.value?.snapshot() ?? draft.value.doc_json,
        )
      },
    }),
  refId: () => id.value || null,
})

watch(id, load, { immediate: true })
watch(period, (value) => {
  if (documentPreview.value?.period !== value) documentPreview.value = null
})

/** 写入试算结果并切换到核对视图。 @param value 试算结果 @param signatures 节点指纹表 @param docSnapshot 正文快照 */
function showPreview(
  value: ReportPreview,
  signatures: Record<string, string>,
  docSnapshot?: ReportDocument,
): void {
  preview.value = value
  previewStale.value = false
  section.value = 'check'
  const byId = docSnapshot
    ? previewByIdMap(docSnapshot, value.nodes, signatures)
    : {}
  documentPreview.value = {
    period: value.period,
    nodes: value.nodes,
    signatures,
    byId,
  }
}

watch(
  [() => JSON.stringify(draft.value), period],
  () => {
    if (preview.value) previewStale.value = true
  },
  { flush: 'sync' },
)

/** 加载报告模板并初始化编辑草稿与默认报告期。 */
function load(): void {
  saves.cancel()
  trials.cancel()
  periods.cancel()
  template.value = null
  preview.value = null
  documentPreview.value = null
  previewStale.value = false
  period.value = ''
  periodTimezone.value = null
  periodWarning.value = ''
  canDefaultPeriod.value = true
  error.value = ''
  isSaving.value = false
  isTrialing.value = false
  void raced.run((signal) => api.getReport(id.value, signal), {
    ok: (value) => {
      template.value = value
      draft.value = reportDraft(value)
      savedSnapshot.value = JSON.stringify(draft.value)
      sources.start()
      loadCurrentPeriod()
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => undefined,
  })
}

/** 获取业务时区并设置默认报告期。 */
function loadCurrentPeriod(): void {
  void periods.run((signal) => api.reportRuntime(signal), {
    ok: (runtime) => {
      periodTimezone.value = runtime.timezone
      if (canDefaultPeriod.value) {
        period.value = currentReportPeriod(
          draft.value.granularity ?? 'month',
          runtime.timezone,
          nowStamp(),
        )
        canDefaultPeriod.value = false
      }
    },
    fail: () => {
      periodTimezone.value = null
      periodWarning.value = '未能读取业务时区，请手动填写报告期'
    },
    settled: () => undefined,
  })
}

/** 更新报告周期并按时区重置默认报告期。 @param value 新报告周期 */
function changeGranularity(value: ReportTemplate['granularity']): void {
  draft.value.granularity = value
  const timezone = periodTimezone.value
  canDefaultPeriod.value = timezone === null
  period.value = timezone
    ? currentReportPeriod(value, timezone, nowStamp())
    : ''
}

/** 手动更新当前报告期。 @param value 报告期文本 */
function changePeriod(value: string): void {
  canDefaultPeriod.value = false
  period.value = value
}

/** 离开页面前确认是否放弃未保存修改。 */
async function confirmLeave(): Promise<boolean> {
  if (!isDirty.value) return true
  return await confirm.ask({
    title: '尚有未保存的报告修改',
    message: '离开后将丢失本次正文与指标修改。是否离开？',
    danger: true,
  })
}

const workspacePage = useWorkspacePage()
let isAlive = true
let isKeepAliveActive = true

onActivated(() => {
  isKeepAliveActive = true
})
onDeactivated(() => {
  isKeepAliveActive = false
})
onBeforeUnmount(() => {
  isAlive = false
  isKeepAliveActive = false
  raced.cancel()
  periods.cancel()
  trials.cancel()
  saves.cancel()
})

/** 保存当前报告模板草稿。 */
async function save(): Promise<boolean> {
  if (!template.value) return false
  error.value = ''
  isSaving.value = true
  let isSaved = false
  const payload = reportUpdate(draft.value, template.value.row_version)
  const snapshot = JSON.stringify(draft.value)
  await saves.run(() => api.saveReport(id.value, payload), {
    ok: (value) => {
      template.value = value
      savedSnapshot.value = snapshot
      isSaved = true
      toast.success('模板已保存')
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      isSaving.value = false
    },
  })
  return isSaved
}

/** 按当前草稿与报告期执行试算并展示预览结果。 */
async function trial(): Promise<void> {
  if (!template.value) return
  error.value = ''
  isTrialing.value = true
  const signature = JSON.stringify([draft.value, period.value])
  const signatures = editor.value?.signatures?.() ?? {}
  const docSnapshot = editor.value?.snapshot?.() ?? draft.value.doc_json
  await trials.run(
    (signal) => api.previewReport(id.value, period.value, draft.value, signal),
    {
      ok: (value) => {
        if (signature !== JSON.stringify([draft.value, period.value])) {
          preview.value = value
          previewStale.value = true
          return
        }
        showPreview(value, signatures, docSnapshot)
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        isTrialing.value = false
      },
    },
  )
}

/** 保存必要改动并提交报告生成任务。 */
async function generate(): Promise<void> {
  if (!template.value) return
  if (isDirty.value && !(await save())) return
  if (isDirty.value) {
    error.value = '保存期间模板又有修改，请再次保存并生成'
    return
  }
  error.value = ''
  isSaving.value = true
  try {
    const job = await api.generateReport(id.value, period.value)
    if (
      !isAlive ||
      !isKeepAliveActive ||
      workspacePage?.active.value === false
    ) {
      toast.success('报告生成任务已提交，请在生成记录中查看')
      return
    }
    await router.push({ path: '/reports/renders', query: { render: job.id } })
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    isSaving.value = false
  }
}

/** 打开业务节点插入弹窗。 @param kind 初始选中的节点种类 */
function openInsertNode(kind: NodeKind | null = null): void {
  initialNodeKind.value = kind
  isNodeOpen.value = true
}

/** 向正文编辑器插入业务节点。 @param node 待插入节点 */
function insert(node: ReportDocument): void {
  editor.value?.insert(node)
}

/** 供助手向正文编辑器插入业务节点，失败时抛出错误。 @param node 待插入节点 */
function insertForAssistant(node: ReportDocument): void {
  if (editor.value === null) throw new Error('报告编辑器尚未就绪')
  if (!editor.value.insert(node)) throw new Error('正文插入失败，请稍后再试')
}

/** 供助手按指定报告期与草稿执行试算并同步报告期。 @param nextPeriod 报告期 @param body 草稿正文 */
async function previewForAssistant(
  nextPeriod: string,
  body: ReportBody,
): Promise<ReportPreview> {
  const result = await api.previewReport(id.value, nextPeriod, body)
  canDefaultPeriod.value = false
  period.value = nextPeriod
  return result
}
</script>

<template>
  <AppShell
    :title="draft.name || '编辑报告'"
    back-to="/reports"
    subtitle="配置采集/接口/台账来源、排版正文并试算生成 Word"
    :compact-navigation-at="1440"
  >
    <template #actions>
      <ReportEditorToolbar
        :period="period"
        :granularity="draft.granularity ?? 'month'"
        :has-template="Boolean(template)"
        :is-dirty="isDirty"
        :is-saving="isSaving"
        :is-trialing="isTrialing"
        :can-edit="canEdit"
        :can-generate="canGenerate"
        @update:period="changePeriod"
        @trial="trial"
        @save="save"
        @generate="generate"
      />
    </template>

    <div class="flex h-full min-h-0 flex-col gap-3">
      <DtNotice v-if="!template && !error" intent="info">
        {{ LOADING_MESSAGE }}
      </DtNotice>
      <DtNotice v-if="error" intent="danger">{{ error }}</DtNotice>
      <PageWarning
        v-if="periodWarning"
        title="报告期需要核对"
        :message="periodWarning"
      />
      <div
        v-if="template"
        class="flex flex-wrap items-center gap-3 text-xs text-text-secondary"
      >
        <DtTag size="sm" :intent="isDirty ? 'warning' : 'success'">{{
          isDirty ? '有未保存修改' : '模板已保存'
        }}</DtTag>
        <span
          >① 配置采集/API来源 → ② 插入图表表格与指标 → ③ 试算核对后生成
          Word</span
        >
        <span v-if="documentPreview" class="text-accent-on-surface">
          纸面已载入 {{ documentPreview.period }} 试算数据（与 Word 列宽对齐）
        </span>
      </div>

      <DtResizableLayout
        v-if="template"
        class="min-h-0 flex-1"
        storage-key="dt.report-editor.layout.v2"
        :stack-at="960"
        :panes="[
          { id: 'document', label: '报告正文', size: 68, minSize: 420 },
          {
            id: 'settings',
            label: '报告配置',
            size: 32,
            minSize: 320,
            maxSize: 560,
          },
        ]"
      >
        <template #document>
          <div class="flex h-full min-h-0 flex-col gap-2">
            <QuickInsertBar
              v-if="canEdit"
              :page="draft.page_json ?? {}"
              :disabled="isSaving"
              @insert-node="openInsertNode"
              @insert-page-break="editor?.insertPageBreak()"
              @insert-toc="editor?.insertToc()"
              @open-page="isPageOpen = true"
            />
            <ReportEditor
              ref="editor"
              class="min-h-0 flex-1"
              :model-value="draft.doc_json ?? { type: 'doc' }"
              :page="draft.page_json ?? {}"
              :title="draft.name"
              :disabled="!canEdit || isSaving"
              :save-document="save"
              :metrics="draft.metrics ?? []"
              :api-sources="draft.api_sources ?? []"
              :collect-sources="draft.collect_sources ?? []"
              :period="period"
              :source-catalog="sourceCatalog"
              :document-preview="documentPreview"
              @update:model-value="draft.doc_json = $event"
              @update:page="draft.page_json = $event"
            />
          </div>
        </template>

        <template #settings>
          <aside
            class="flex min-h-0 flex-1 flex-col gap-3 overflow-auto pb-16 pr-1"
          >
            <div class="flex w-full max-w-2xl flex-col gap-3">
              <DtSegmented
                v-model="section"
                :options="SECTIONS"
                variant="tabs"
                block
                aria-label="报告配置分区"
              />
              <div v-show="section === 'sources'" class="flex flex-col gap-3">
                <CollectSourcePanel
                  :model-value="draft.collect_sources ?? []"
                  :metrics="draft.metrics ?? []"
                  :document="draft.doc_json ?? { type: 'doc' }"
                  :disabled="!canEdit || isBusy"
                  @update:model-value="draft.collect_sources = $event"
                  @create-metrics="
                    draft.metrics = [...(draft.metrics ?? []), ...$event]
                  "
                />
                <ApiSourcePanel
                  :model-value="draft.api_sources ?? []"
                  :metrics="draft.metrics ?? []"
                  :document="draft.doc_json ?? { type: 'doc' }"
                  :period="period"
                  :granularity="draft.granularity ?? 'month'"
                  :disabled="!canEdit || isBusy"
                  @update:model-value="draft.api_sources = $event"
                  @create-metrics="
                    draft.metrics = [...(draft.metrics ?? []), ...$event]
                  "
                />
                <DtButton
                  v-if="canEdit"
                  size="sm"
                  icon="plus"
                  @click="openInsertNode('line')"
                >
                  从以上来源插入图表或表格
                </DtButton>
              </div>

              <div v-show="section === 'metrics'" class="flex flex-col gap-3">
                <MetricPanel
                  :model-value="draft.metrics ?? []"
                  :api-sources="draft.api_sources ?? []"
                  :collect-sources="draft.collect_sources ?? []"
                  :document="draft.doc_json ?? { type: 'doc' }"
                  :disabled="!canEdit || isBusy"
                  @update:model-value="draft.metrics = $event"
                  @insert="
                    insert({
                      type: 'metricRef',
                      attrs: metricRefAttrs(
                        $event,
                        draft.metrics ?? [],
                        draft.api_sources ?? [],
                      ),
                    })
                  "
                />
                <DtButton
                  v-if="canEdit"
                  size="sm"
                  variant="outline"
                  icon="plus"
                  @click="openInsertNode('condText')"
                >
                  插入条件文本或公式计算
                </DtButton>
              </div>

              <div v-show="section === 'check'" class="flex flex-col gap-3">
                <PageWarning
                  v-if="section === 'check' && previewStale"
                  title="草稿已变更，试算数据待更新"
                  message="下方仍保留上次核对结果以便对照排查；点击顶部“试算”即可刷新最新数据。"
                />
                <DtNotice v-if="!preview" intent="info">
                  选择报告期并点击“试算”，查看指标、采集数据、第三方 API
                  取数结果与正文图表预览。
                </DtNotice>
                <PreviewPanel v-if="preview" :preview="preview" />
              </div>

              <TemplateSettingsCard
                v-show="section === 'template'"
                :name="draft.name"
                :description="draft.description"
                :granularity="draft.granularity ?? 'month'"
                :enabled="draft.is_enabled ?? true"
                :page="draft.page_json ?? {}"
                :disabled="!canEdit || isBusy"
                :can-edit="canEdit"
                @update:name="draft.name = $event"
                @update:description="draft.description = $event"
                @update:granularity="changeGranularity"
                @update:enabled="draft.is_enabled = $event"
                @open-page="isPageOpen = true"
              />
            </div>
          </aside>
        </template>
      </DtResizableLayout>

      <PageDialog
        v-model="isPageOpen"
        :page="draft.page_json ?? {}"
        @save="draft.page_json = $event"
      />
      <NodeDialog
        v-model="isNodeOpen"
        :initial-kind="initialNodeKind"
        :metrics="draft.metrics ?? []"
        :api-sources="draft.api_sources ?? []"
        :collect-sources="draft.collect_sources ?? []"
        @insert="insert"
      />
      <AiDock
        v-if="template"
        :ai="ai"
        surface-label="报告模板编辑器"
        hint="助手只修改未保存草稿；请审阅、校验后再手动保存。"
        :starters="[
          '帮我根据现有台账设计这份月报的指标和正文',
          '检查当前模板结构并试算本期数据',
          '把页面设置成适合正式汇报的版式',
        ]"
      />
    </div>
  </AppShell>
</template>
