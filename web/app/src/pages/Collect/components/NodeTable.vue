<script setup lang="ts">
/** @fileoverview 已导入点位表组件，提供点位配置、实时值展示、历史开关与批量操作。 */
import { computed, ref, watch } from 'vue'
import type {
  CollectPoint,
  CollectPointItemInput,
  CollectSource,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtCheckbox,
  DtDataView,
  DtIconButton,
  DtSwitch,
  DtSelect,
  DtTag,
  DtTooltip,
} from '@dt/ui'

import * as collect from '@/api/collect'
import PermGuard from '@/components/PermGuard.vue'
import { useViewMode } from '@/composables/useViewMode'
import { useAuthStore } from '@/stores/auth'
import { POINT_STATUS_OPTIONS } from '../scripts/pointStatus'
import {
  nodeTableColumns,
  useCompactPointTable,
} from '../scripts/nodeTableColumns'
import { useArchiveOps } from '../scripts/useArchiveOps'
import { useForceDelete } from '../scripts/useForceDelete'
import { useLiveValues } from '../scripts/useLiveValues'
import { usePointEditing } from '../scripts/usePointEditing'
import { usePointList } from '../scripts/usePointList'
import { usePointOps } from '../scripts/usePointOps'
import BatchEditDialog from './BatchEditDialog.vue'
import BatchActionBar from './BatchActionBar.vue'
import ForceDeleteDialog from './ForceDeleteDialog.vue'
import ImportPointsDialog from './ImportPointsDialog.vue'
import HttpPointMappingDialog from './HttpPointMappingDialog.vue'
import HttpPointMappingButton from './HttpPointMappingButton.vue'
import S7DbBatchButton from './S7DbBatchButton.vue'
import S7DbBatchDialog from './S7DbBatchDialog.vue'
import NodeTableNotices from './NodeTableNotices.vue'
import NodeTableToolbar from './NodeTableToolbar.vue'
import PointCard from './PointCard.vue'
import PointDetailDialog from './PointDetailDialog.vue'
import PointFormDialog from './PointFormDialog.vue'
import PointValueCell from './PointValueCell.vue'
import WriteValueDialog from './WriteValueDialog.vue'

// 状态筛选提示文案
const STATUS_FILTER_HINT =
  '状态筛选覆盖当前数据源的全部点位。“全部异常”包含等待数据、数据陈旧和质量异常；状态变化后点击“刷新列表”重新查询。'

const props = defineProps<{ source: CollectSource }>()
const emit = defineEmits<{ 'points-changed': [] }>()

const batchEditing = ref<CollectPoint[] | null>(null)
const httpMappingOpen = ref(false)
const s7BatchOpen = ref(false)
const detail = ref<CollectPoint | null>(null)
const detailSample = computed(() =>
  detail.value === null
    ? undefined
    : live.samples.value.get(detail.value.node_key),
)
/**
 * 判断指定点位的当前读数是否陈旧。
 * @param nodeKey 点位节点键
 */
function isStale(nodeKey: string): boolean {
  return !live.isConnected.value || live.staleKeys.value.has(nodeKey)
}
const detailStale = computed(
  () => detail.value !== null && isStale(detail.value.node_key),
)

const auth = useAuthStore()
const canManage = computed(() =>
  auth.can([PERMISSION_CODES.collectManage], 'all'),
)

const { tableArea, layout, minWidth } = useCompactPointTable()
const COLUMNS = computed(() => nodeTableColumns(canManage.value, layout.value)) // 表格列定义

const sourceId = computed(() => props.source.id)
const sourceProtocol = computed(() => props.source.protocol)
const view = useViewMode(`collect-points-${sourceProtocol.value}`)

const { keyword, status, setStatus, list, emptyState } = usePointList(
  () => sourceId.value,
  () => props.source.protocol,
)

const live = useLiveValues(sourceId)
const ops = usePointOps(() => sourceId.value)

/** 点位增删或导入完成后刷新列表并通知外层同步数据源统计。 */
async function onPointsChanged(): Promise<void> {
  emit('points-changed')
  await list.reload()
}

/**
 * 创建点位并在成功后通知外层同步数据源统计。
 * @param item 新建点位数据
 */
async function createPoint(item: CollectPointItemInput): Promise<boolean> {
  const created = await ops.create(item)
  if (created) emit('points-changed')
  return created
}

const editing = usePointEditing({ ...ops, create: createPoint }, () =>
  list.reload(),
)
const archive = useArchiveOps(() => list.reload())
const removal = useForceDelete<CollectPoint>(
  (point, force) => collect.deletePoint(point.id, force),
  (_point, message) => `${message}。强制删除会使这些引用失效。`,
  onPointsChanged,
)
const batchRemoval = useForceDelete<readonly CollectPoint[]>(
  (points, force) =>
    collect.deletePoints(
      points.map((point) => point.id),
      force,
    ),
  (_points, message) => `${message}。强制删除会使这些引用失效。`,
  onPointsChanged,
  (points) => `已删除 ${points.length} 个点位`,
)
const selectedRows = computed(() =>
  list.items.value.filter((point) => archive.selected.value.has(point.id)),
)
const batchConflictDetails = computed(() => {
  const points = new Map(
    batchRemoval.target.value?.map((point) => [
      `points[${point.id}]`,
      point.code,
    ]),
  )
  return batchRemoval.details.value.flatMap((detail) => {
    const code = points.get(detail.field)
    if (detail.code !== 'point_bound' || code === undefined) return []
    return [{ ...detail, message: `${code} · ${detail.message}` }]
  })
})

const hasPoints = computed(() => list.total.value > 0)
const hasRows = computed(() => list.items.value.length > 0)
const hasSelection = computed(() => archive.selectedCount.value > 0)

const batchDeleteName = computed(
  () => `${batchRemoval.target.value?.length ?? 0} 个点位`,
)

const writeSample = computed(() =>
  editing.writing.value === null
    ? undefined
    : live.samples.value.get(editing.writing.value.node_key),
)

/** 刷新当前点位列表数据。 */
async function reload(): Promise<void> {
  await list.reload()
}

/** 打开所选点位的批量编辑弹窗。 */
function openBatchEdit(): void {
  batchEditing.value = selectedRows.value
}

/**
 * 将长寻址串拆分为前后两段以便中段省略展示。
 * @param address 完整寻址串
 */
function splitAddress(address: string): { head: string; tail: string } {
  if (address.length <= 28) return { head: address, tail: '' }
  const minStart = Math.max(8, address.length - 24)
  const maxStart = Math.max(minStart, address.length - 12)
  const segment = address.slice(minStart, maxStart + 1)
  const dot = segment.indexOf('.')
  const slash = segment.indexOf('/')
  const offset =
    dot >= 0 && slash >= 0 ? Math.min(dot, slash) : Math.max(dot, slash)
  const cut = offset >= 0 ? minStart + offset : address.length - 18
  return { head: address.slice(0, cut), tail: address.slice(cut) }
}

/** 选中当前页的全部点位。 */
function selectPage(): void {
  archive.selectAll(list.items.value.map((one) => one.id))
}

defineExpose({ reload })

watch(
  sourceId,
  () => {
    archive.clearSelection()
    detail.value = null
  },
  { immediate: true },
)

watch(
  () => [
    list.pager.value.page,
    list.pager.value.size,
    keyword.value,
    status.value,
  ],
  () => archive.clearSelection(),
)
watch(list.items, (rows) => {
  const ids = new Set(rows.map((row) => row.id))
  archive.selected.value = new Set(
    [...archive.selected.value].filter((id) => ids.has(id)),
  )
})
</script>

<template>
  <DtCard icon="table" title="点位" padding="sm" class="flex min-h-0 flex-col">
    <template #actions>
      <DtTag v-if="hasPoints" size="sm">
        {{ list.total.value }}
      </DtTag>
    </template>

    <div ref="tableArea" class="flex min-h-0 flex-1 flex-col gap-3">
      <NodeTableNotices
        :source="source"
        :is-connected="live.isConnected.value"
      />

      <BatchActionBar
        v-if="hasSelection"
        :count="archive.selectedCount.value"
        :busy="archive.batchBusy.value"
        @edit="openBatchEdit"
        @batch="archive.batchArchive"
        @remove="batchRemoval.ask(selectedRows)"
        @clear="archive.clearSelection"
      />

      <DtDataView
        v-model:view="view"
        class="node-table min-h-0 flex-1"
        :columns="COLUMNS"
        :rows="list.items.value"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :empty="emptyState"
        :layout="{
          minWidth,
          fixedLayout: true,
          cardColumns: 4,
          cardMinWidth: '18rem',
        }"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload()"
      >
        <template #toolbar>
          <DtTooltip :content="STATUS_FILTER_HINT">
            <DtSelect
              :model-value="status"
              :options="POINT_STATUS_OPTIONS"
              aria-label="点位状态"
              size="sm"
              @update:model-value="setStatus"
            />
          </DtTooltip>
          <DtButton
            variant="outline"
            size="sm"
            icon="refresh-cw"
            :loading="list.loading.value"
            @click="list.reload()"
          >
            刷新列表
          </DtButton>
          <NodeTableToolbar
            v-model:keyword="keyword"
            :has-rows="hasRows"
            :exporting="editing.exporting.value"
            @search="list.reloadFromFirstPage()"
            @select-page="selectPage"
            @create="editing.openCreate"
            @import-csv="editing.importOpen.value = true"
            @export-csv="editing.exportCsv(source.code)"
          />
          <HttpPointMappingButton
            v-if="source.protocol === 'http'"
            @open="httpMappingOpen = true"
          />
          <S7DbBatchButton
            v-if="source.protocol === 's7'"
            @open="s7BatchOpen = true"
          />
        </template>

        <template #summary
          >共 {{ list.total.value }} 个点位 · 本页
          {{ list.items.value.length }} 个</template
        >

        <template #card="{ row }">
          <PointCard
            :point="row"
            :sample="live.samples.value.get(row.node_key)"
            :stale="isStale(row.node_key)"
            :selected="archive.selected.value.has(row.id)"
            :archive-busy="archive.rowBusy.value.has(row.id)"
            :can-write="source.protocol === 'opcua'"
            :error="archive.failures.value.get(row.id)"
            @detail="detail = row"
            @select="archive.toggleSelect(row.id, $event)"
            @archive="archive.toggleArchive(row, $event)"
            @write="editing.openWrite(row)"
            @edit="editing.openEdit(row)"
            @remove="removal.ask(row)"
          />
        </template>

        <template #cell-select="{ row }">
          <DtCheckbox
            :model-value="archive.selected.value.has(row.id)"
            :aria-label="`选择 ${row.name}`"
            @update:model-value="archive.toggleSelect(row.id, $event)"
          />
        </template>

        <template #cell-name="{ row }">
          <DtButton
            variant="ghost"
            size="sm"
            class="max-w-full"
            :title="row.name"
            @click="detail = row"
          >
            <span class="block truncate">
              {{ row.name }}
            </span>
          </DtButton>
          <span
            v-if="archive.failures.value.has(row.id)"
            class="block text-xs text-state-danger"
          >
            {{ archive.failures.value.get(row.id) }}
          </span>
        </template>

        <template #cell-code="{ row }">
          <DtTag mono size="sm" class="max-w-full" :title="row.code">
            <span class="min-w-0 truncate leading-normal">{{ row.code }}</span>
          </DtTag>
        </template>

        <template #cell-address="{ row }">
          <span
            class="flex min-w-0 whitespace-nowrap font-mono text-xs"
            :title="row.address"
          >
            <span class="min-w-0 truncate">{{
              splitAddress(row.address).head
            }}</span>
            <span
              v-if="splitAddress(row.address).tail"
              class="shrink-0 whitespace-nowrap"
              >{{ splitAddress(row.address).tail }}</span
            >
          </span>
        </template>

        <template #cell-type="{ row }">
          <span class="text-xs text-text-secondary">
            {{ row.data_type }}
          </span>
        </template>

        <template #cell-unit="{ row }">
          <span class="text-xs text-text-secondary">
            {{ row.unit ?? '—' }}
          </span>
        </template>

        <template #cell-value="{ row }">
          <PointValueCell
            :sample="live.samples.value.get(row.node_key)"
            :unit="row.unit"
            :stale="isStale(row.node_key)"
          />
        </template>

        <template #cell-archive="{ row }">
          <DtSwitch
            size="sm"
            :model-value="row.archive_enabled"
            :disabled="archive.rowBusy.value.has(row.id) || !canManage"
            :aria-label="
              row.archive_enabled
                ? `正在记录历史：${row.name}`
                : `未记录历史：${row.name}`
            "
            @update:model-value="archive.toggleArchive(row, $event)"
          />
        </template>

        <template #cell-actions="{ row }">
          <div class="flex items-center justify-end gap-1">
            <PermGuard
              v-if="source.protocol === 'opcua'"
              :codes="[PERMISSION_CODES.collectOperate]"
            >
              <DtIconButton
                icon="send"
                label="写值"
                intent="primary"
                @click="editing.openWrite(row)"
              />
            </PermGuard>
            <PermGuard :codes="[PERMISSION_CODES.collectManage]">
              <DtIconButton
                icon="settings-2"
                intent="primary"
                label="点位设置（记录历史 / 归档死区 / 心跳 / 保留期）"
                @click="editing.openEdit(row)"
              />
              <DtIconButton
                icon="trash"
                intent="danger"
                label="删除点位"
                @click="removal.ask(row)"
              />
            </PermGuard>
          </div>
        </template>
      </DtDataView>
    </div>

    <BatchEditDialog
      v-if="batchEditing"
      :points="batchEditing"
      @close="batchEditing = null"
      @saved="list.reload()"
    />
    <PointDetailDialog
      :point="detail"
      :source="source"
      :last-good="detail ? live.lastGood.get(detail.node_key) : undefined"
      :sample="detailSample"
      :stale="detailStale"
      @close="detail = null"
    />

    <PointFormDialog
      v-model="editing.formOpen.value"
      :point="editing.editing.value"
      :protocol="source.protocol"
      :busy="editing.formBusy.value"
      @create="editing.create"
      @update="editing.update"
    />

    <WriteValueDialog
      v-model="editing.writeOpen.value"
      :point="editing.writing.value"
      :sample="writeSample"
      :busy="editing.writeBusy.value"
      @write="editing.write"
    />

    <ImportPointsDialog
      v-model="editing.importOpen.value"
      :source="source"
      @imported="onPointsChanged"
    />
    <HttpPointMappingDialog
      v-if="source.protocol === 'http'"
      v-model="httpMappingOpen"
      :source-id="source.id"
      @imported="onPointsChanged"
    />
    <S7DbBatchDialog
      v-if="source.protocol === 's7'"
      v-model="s7BatchOpen"
      :source-id="source.id"
      @imported="onPointsChanged"
    />

    <ForceDeleteDialog
      v-model="removal.open.value"
      title="删除点位"
      :name="removal.target.value?.name"
      message="它已归档的历史会保留，按编码存放。此操作不可撤销。"
      :conflict="removal.conflict.value"
      :loading="removal.busy.value"
      @confirm="removal.confirm"
    />

    <ForceDeleteDialog
      v-model="batchRemoval.open.value"
      title="批量删除点位"
      :name="batchDeleteName"
      message="它们已归档的历史会保留，按编码存放。此操作不可撤销。"
      :conflict="batchRemoval.conflict.value"
      :details="batchConflictDetails"
      :loading="batchRemoval.busy.value"
      @confirm="batchRemoval.confirm"
    />
  </DtCard>
</template>
