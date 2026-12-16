<script setup lang="ts">
/** @fileoverview 生成记录、状态轮询、产物下载与警告。 */
import {
  computed,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
} from 'vue'
import { RouterLink, useRoute } from 'vue-router'
import {
  DtButton,
  DtPagination,
  DtDataView,
  DtModal,
  DtNotice,
  DtTag,
  DtIconButton,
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

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'template', label: '报告模板' },
  { key: 'period', label: '报告期', width: '9rem', card: 'title' },
  { key: 'created', label: '提交时间', width: '12rem' },
  { key: 'status', label: '状态', width: '7rem' },
  { key: 'warnings', label: '提示' },
  {
    key: 'actions',
    label: '操作',
    width: '5rem',
    align: 'right',
    card: 'actions',
  },
]
const limit = ref(20)
const selected = ref<ReportRender | null>(null)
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
  void catalog.run(() => api.listReportChoices(), {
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
  for (const transfer of downloads.value.values()) transfer.cancel()
  downloads.value.clear()
})
const toast = useToast()
/**
 * 下载文件名：模板名-报告期，几份下下来分得清；模板名取不到时退回记录 id。
 * @param row 生成记录
 */
function fileNameOf(row: ReportRender): string {
  const template = row.template_id ? templateNames.value[row.template_id] : ''
  const stem = template ? `${template}-${row.period}` : `report-${row.id}`
  return `${stem.replace(/[\\/:*?"<>|]/g, '_')}.docx`
}
/**
 * 下载一份产物。⚠ 失败走吐司不走 error：error 是列表取数那一格，写进去整张列表
 * 会被换成「加载失败」，下一次轮询又把那句话冲掉。
 * @param row 生成记录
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
    subtitle="任务状态与 Word 产物"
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
          hint: '在报告编辑页选择报告期并生成报告后，可在此查看任务状态和下载 Word 文件。',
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
      :model-value="selected !== null"
      title="生成提示"
      @update:model-value="selected = null"
    >
      <DtNotice v-if="selected?.error" intent="danger">{{
        selected.error
      }}</DtNotice>
      <p v-for="warning in selected?.warnings" :key="warning">
        {{ warning }}
      </p>
      <p v-if="!selected?.warnings.length && !selected?.error">
        没有生成警告。
      </p>
    </DtModal>
  </AppShell>
</template>
