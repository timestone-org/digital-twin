<script setup lang="ts">
/** @fileoverview 报告生成记录列表、状态轮询、在线预览与产物下载页面。 */
import {
  computed,
  defineAsyncComponent,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import {
  DtButton,
  DtDataView,
  DtIconButton,
  DtModal,
  DtNotice,
  DtPagination,
  DtSpinner,
  DtTag,
  useToast,
} from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import type { DtDataColumn, ReportRender } from '@dt/contracts'
import * as api from '@/api/reports'
import { AppShell } from '@/components/layout'
import PermGuard from '@/components/PermGuard.vue'
import { useRacedFetch, type RacedFetch } from '@/composables/useRacedFetch'
import { describeError } from '@/composables/useAsyncList'
import { useCursorPages } from '@/composables/useCursorPages'
import { useViewMode } from '@/composables/useViewMode'
import { downloadBytes } from '@/utils/downloadJson'
import { formatDateTime } from '@/utils/datetime'

const ReportDocumentPreview = defineAsyncComponent(
  () => import('@/features/reports/components/ReportDocumentPreview.vue'),
)

// 生成记录表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'template', label: '报告模板' },
  { key: 'period', label: '报告期', width: '9rem', card: 'title' },
  { key: 'created', label: '提交时间', width: '12rem' },
  { key: 'status', label: '状态', width: '7rem' },
  { key: 'warnings', label: '提示' },
  {
    key: 'actions',
    label: '操作',
    width: '7rem',
    align: 'right',
    card: 'actions',
  },
]
const limit = ref(20)
const selected = ref<ReportRender | null>(null)
const previewRow = ref<ReportRender | null>(null)
const previewBlob = shallowRef<Blob | null>(null)
const previewLoading = ref(false)
const previewError = ref('')
const previewFetch = useRacedFetch()
const route = useRoute()
const renderId = computed(() =>
  typeof route.query.render === 'string' ? route.query.render : undefined,
)
const templateId = computed(() =>
  typeof route.query.template === 'string' ? route.query.template : undefined,
)
const view = useViewMode('report-renders')
const catalog = useRacedFetch()
const downloads = shallowRef(new Map<string, RacedFetch>())
const templateNames = ref<Record<string, string>>({})
const pages = useCursorPages<ReportRender, string>(fetchRows, describeError)
const { items: rows, problem: error, loading, pageNumber, hasNext } = pages
const active = computed(() =>
  rows.value.some(
    (row) => row.status === 'pending' || row.status === 'running',
  ),
)
const labels = {
  pending: '排队中',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
}
let timer: ReturnType<typeof setInterval> | undefined

/**
 * 按当前查询条件拉取生成记录列表或单条记录。
 * @param after 分页游标
 * @param signal 请求取消信号
 */
function fetchRows(after: string | null, signal: AbortSignal) {
  const id = renderId.value
  return id
    ? api
        .getReportRender(id, signal)
        .then((row) => ({ items: [row], next: null, has_more: false }))
    : api.listReportRenders(
        after ?? undefined,
        templateId.value,
        signal,
        limit.value,
      )
}

watch(
  [renderId, templateId, limit],
  () => {
    selected.value = null
    void pages.reload()
  },
  { immediate: true },
)

onMounted(() => {
  void catalog.run((signal) => api.listReportChoices(signal), {
    ok: (items) => {
      templateNames.value = Object.fromEntries(
        items.map((item) => [item.id, item.name]),
      )
    },
    fail: () => undefined,
    settled: () => undefined,
  })
  timer = setInterval(() => {
    if (active.value && !loading.value) void pages.refresh()
  }, 2000)
})

onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  catalog.cancel()
  previewFetch.cancel()
  for (const transfer of downloads.value.values()) transfer.cancel()
  downloads.value.clear()
})

const toast = useToast()

/**
 * 生成指定报告记录的下载文件名。
 * @param row 报告生成记录
 */
function fileNameOf(row: ReportRender): string {
  const template = row.template_id ? templateNames.value[row.template_id] : ''
  const stem = template ? `${template}-${row.period}` : `report-${row.id}`
  return `${stem.replace(/[\\/:*?"<>|]/g, '_')}.docx`
}

/**
 * 打开指定生成记录的在线预览弹窗并加载文件内容。
 * @param row 报告生成记录
 */
function openPreview(row: ReportRender): void {
  previewRow.value = row
  previewBlob.value = null
  previewError.value = ''
  previewLoading.value = true
  void previewFetch.run((signal) => api.previewReportFile(row.id, signal), {
    ok: (blob) => {
      previewBlob.value = blob
    },
    fail: (caught) => {
      previewError.value = describeError(caught)
    },
    settled: () => {
      previewLoading.value = false
    },
  })
}

/** 关闭在线预览弹窗并取消未完成的预览请求。 */
function closePreview(): void {
  previewFetch.cancel()
  previewRow.value = null
  previewBlob.value = null
  previewError.value = ''
  previewLoading.value = false
}

/**
 * 触发或取消指定生成记录的文件下载。
 * @param row 报告生成记录
 */
async function download(row: ReportRender): Promise<void> {
  const current = downloads.value.get(row.id)
  if (current) {
    current.cancel()
    forgetDownload(row.id)
    return
  }
  const transfer = useRacedFetch()
  downloads.value = new Map(downloads.value).set(row.id, transfer)
  await transfer.run((signal) => api.downloadReport(row.id, signal), {
    ok: (blob) => downloadBytes(blob, fileNameOf(row)),
    fail: (caught) => toast.error(describeError(caught)),
    settled: () => forgetDownload(row.id),
  })
}

/**
 * 从在线预览弹窗发起原件下载，同记录正在下载时忽略点击而不触发取消。
 * @param row 报告生成记录
 */
function downloadFromPreview(row: ReportRender): void {
  if (downloads.value.has(row.id)) return
  void download(row)
}

/**
 * 移除指定生成记录的进行中下载句柄。
 * @param id 生成记录标识
 */
function forgetDownload(id: string): void {
  const remaining = new Map(downloads.value)
  remaining.delete(id)
  downloads.value = remaining
}
</script>

<template>
  <AppShell
    title="报告生成记录"
    back-to="/reports"
    subtitle="任务状态、在线预览与 Word 产物下载"
  >
    <template #actions>
      <DtIconButton
        size="sm"
        :loading="loading"
        variant="ghost"
        intent="neutral"
        icon="refresh-cw"
        label="刷新"
        @click="pages.refresh()"
      />
    </template>
    <div class="flex h-full min-h-0 flex-col gap-3">
      <div
        v-if="renderId || templateId"
        class="flex items-center gap-3 text-sm"
      >
        <span v-if="renderId">当前生成记录</span>
        <span v-else-if="templateId">
          模板：{{ templateNames[templateId] ?? templateId }}
        </span>
        <RouterLink
          class="text-accent-on-surface underline"
          to="/reports/renders"
        >
          查看全部记录
        </RouterLink>
      </div>
      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :layout="{ fixedLayout: true, minWidth: '56rem' }"
        :rows="rows"
        :loading="loading"
        :error="error"
        :empty="{
          title: '暂无生成记录',
          hint: '在报告编辑页选择报告期并生成报告后，可在此查看任务状态、在线预览和下载 Word 文件。',
        }"
        @retry="pages.refresh()"
      >
        <template #summary>本页 {{ rows.length }} 条记录</template>
        <template #cell-template="{ row }">
          <RouterLink
            v-if="row.template_id"
            class="block truncate font-medium text-accent-on-surface hover:underline"
            :title="templateNames[row.template_id] ?? row.template_id"
            :to="`/reports/templates/${row.template_id}`"
          >
            {{ templateNames[row.template_id] ?? row.template_id }}
          </RouterLink>
          <span v-else>Word 导入</span>
        </template>
        <template #cell-period="{ row }">{{
          row.kind === 'import' ? 'Word 导入' : row.period
        }}</template>
        <template #cell-created="{ row }">{{
          formatDateTime(row.created_at)
        }}</template>
        <template #cell-status="{ row }">
          <DtTag
            :intent="
              row.status === 'succeeded'
                ? 'success'
                : row.status === 'failed'
                  ? 'danger'
                  : 'info'
            "
          >
            {{ labels[row.status] }}
          </DtTag>
        </template>
        <template #cell-warnings="{ row }">
          <p
            v-if="!row.error && row.warnings.length === 0"
            class="m-0 text-xs text-text-disabled"
          >
            无提示
          </p>
          <DtButton
            v-else
            variant="ghost"
            size="sm"
            class="max-w-full"
            :title="row.error ?? undefined"
            icon="activity"
            @click="selected = row"
          >
            {{ row.error || `${row.warnings.length} 条提示` }}
          </DtButton>
        </template>
        <template #cell-actions="{ row }">
          <div class="flex items-center justify-end gap-1">
            <DtIconButton
              v-if="row.status === 'succeeded' && row.kind === 'render'"
              size="sm"
              variant="ghost"
              intent="neutral"
              icon="eye"
              label="在线预览"
              @click="openPreview(row)"
            />
            <PermGuard :codes="[PERMISSION_CODES.reportRender]">
              <DtIconButton
                v-if="row.status === 'succeeded' && row.kind === 'render'"
                size="sm"
                variant="ghost"
                intent="primary"
                :icon="downloads.has(row.id) ? 'close' : 'download'"
                :label="downloads.has(row.id) ? '取消下载' : '下载 Word'"
                @click="download(row)"
              />
            </PermGuard>
          </div>
        </template>
        <template #pagination>
          <DtPagination
            v-if="!renderId"
            class="dt-data-view__pager shrink-0"
            aria-label="报告生成记录翻页"
            :page="pageNumber"
            :size="limit"
            :cursor="{ count: rows.length, hasNext }"
            :disabled="loading"
            @update:page="pages.goToPage"
            @update:size="limit = $event"
          />
        </template>
      </DtDataView>
    </div>

    <DtModal
      width="44rem"
      :model-value="selected !== null"
      title="生成提示与错误详情"
      @update:model-value="selected = null"
    >
      <DtNotice v-if="selected?.error" intent="danger">{{
        selected.error
      }}</DtNotice>
      <p v-for="warning in selected?.warnings" :key="warning" class="text-sm">
        {{ warning }}
      </p>
      <p v-if="!selected?.warnings.length && !selected?.error">
        没有生成警告。
      </p>
      <template #footer>
        <DtButton variant="ghost" intent="neutral" @click="selected = null">
          关闭
        </DtButton>
      </template>
    </DtModal>

    <DtModal
      width="68rem"
      :model-value="previewRow !== null"
      :title="previewRow ? `在线预览 · ${fileNameOf(previewRow)}` : '在线预览'"
      @update:model-value="!$event && closePreview()"
    >
      <div class="flex h-[72vh] min-h-0 flex-col gap-3">
        <DtNotice v-if="previewError" intent="danger">
          {{ previewError }}
        </DtNotice>
        <div
          v-else-if="previewLoading"
          class="flex flex-1 items-center justify-center"
        >
          <DtSpinner />
        </div>
        <ReportDocumentPreview
          v-else-if="previewBlob"
          class="min-h-0 flex-1"
          :blob="previewBlob"
          fit-width
        />
      </div>
      <template #footer>
        <PermGuard :codes="[PERMISSION_CODES.reportRender]">
          <DtButton
            v-if="previewRow"
            size="sm"
            icon="download"
            :loading="downloads.has(previewRow.id)"
            :disabled="downloads.has(previewRow.id)"
            @click="downloadFromPreview(previewRow)"
          >
            下载 Word 原件
          </DtButton>
        </PermGuard>
        <DtButton
          size="sm"
          variant="ghost"
          intent="neutral"
          @click="closePreview"
        >
          关闭
        </DtButton>
      </template>
    </DtModal>
  </AppShell>
</template>
