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
  DtCursorPager,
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
import { useViewMode } from '@/composables/useViewMode'
import { downloadBytes } from '@/utils/downloadJson'
import { formatDateTime } from '@/utils/datetime'

const COLUMNS: readonly DtDataColumn[] = [
  { key: 'template', label: '报告模板' },
  { key: 'period', label: '报告期', card: 'title' },
  { key: 'created', label: '提交时间' },
  { key: 'status', label: '状态' },
  { key: 'warnings', label: '提示' },
  { key: 'actions', label: '操作', card: 'actions' },
]
const rows = ref<ReportRender[]>([])
const next = ref<string | null>(null)
const trail = ref<readonly (string | undefined)[]>([undefined])
const error = ref<string | null>(null)
const loading = ref(false)
const selected = ref<ReportRender | null>(null)
const route = useRoute()
const renderId = computed(() =>
  typeof route.query.render === 'string' ? route.query.render : undefined,
)
const templateId = computed(() =>
  typeof route.query.template === 'string' ? route.query.template : undefined,
)
const view = useViewMode('report-renders')
const raced = useRacedFetch()
const catalog = useRacedFetch()
const downloads = shallowRef(new Map<string, RacedFetch>())
const templateNames = ref<Record<string, string>>({})
const current = computed(() => trail.value[trail.value.length - 1])
const pageNumber = computed(() => trail.value.length)
const hasPrev = computed(() => trail.value.length > 1)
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

function fetchRows(after: string | undefined, signal: AbortSignal) {
  const id = renderId.value
  return id
    ? api
        .getReportRender(id, signal)
        .then((row) => ({ items: [row], next: null, has_more: false }))
    : api.listReportRenders(after, templateId.value, signal)
}

async function reload(after = current.value): Promise<void> {
  loading.value = true
  error.value = null
  await raced.run((signal) => fetchRows(after, signal), {
    ok: (page) => {
      rows.value = page.items
      next.value = page.next
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

watch(
  [renderId, templateId],
  () => {
    rows.value = []
    trail.value = [undefined]
    next.value = null
    selected.value = null
    void reload()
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
    if (active.value && !loading.value) void reload()
  }, 2000)
})
onBeforeUnmount(() => {
  if (timer) clearInterval(timer)
  raced.cancel()
  catalog.cancel()
  for (const transfer of downloads.value.values()) transfer.cancel()
  downloads.value.clear()
})
async function nextPage(): Promise<void> {
  if (next.value === null || loading.value) return
  const after = next.value
  trail.value = [...trail.value, after]
  await reload(after)
}
async function prevPage(): Promise<void> {
  if (!hasPrev.value || loading.value) return
  trail.value = trail.value.slice(0, -1)
  await reload()
}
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
        @click="reload()"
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
        :rows="rows"
        :loading="loading"
        :error="error"
        :empty="{
          title: '还没有生成记录',
          hint: '从报告编辑页选择报告期并生成后，任务状态与 Word 产物会显示在这里。',
        }"
        @retry="reload()"
      >
        <template #cell-template="{ row }">
          <RouterLink
            v-if="row.template_id"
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
              variant="solid"
              intent="primary"
              :icon="downloads.has(row.id) ? 'close' : 'download'"
              :label="downloads.has(row.id) ? '取消下载' : '下载 Word'"
              @click="download(row)"
            />
          </PermGuard>
        </template>
      </DtDataView>
      <DtCursorPager
        v-if="!renderId"
        class="shrink-0"
        aria-label="报告生成记录翻页"
        :page="pageNumber"
        :count="rows.length"
        :has-prev="hasPrev"
        :has-next="next !== null"
        :loading="loading"
        @prev="prevPage"
        @next="nextPage"
      />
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
