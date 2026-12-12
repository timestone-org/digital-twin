<script setup lang="ts">
/**
 * @fileoverview 已导入点位表：配置、分片实时值、历史记录开关与批量操作。
 * 整源订阅与断线陈旧口径见 docs/COLLECT_DESIGN.md §9。
 */
import { computed, ref, watch } from 'vue'
import type { CollectPoint, CollectSource } from '@dt/contracts'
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
import { nodeTableColumns } from '../scripts/nodeTableColumns'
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
import NodeTableNotices from './NodeTableNotices.vue'
import NodeTableToolbar from './NodeTableToolbar.vue'
import PointCard from './PointCard.vue'
import PointDetailDialog from './PointDetailDialog.vue'
import PointFormDialog from './PointFormDialog.vue'
import PointValueCell from './PointValueCell.vue'
import WriteValueDialog from './WriteValueDialog.vue'

/** 状态筛选的口径，挂在筛选框的提示里，不常驻占一行。 */
const STATUS_FILTER_HINT =
  '状态筛选覆盖当前数据源的全部点位。“全部异常”包含等待数据、数据陈旧和质量异常；状态变化后点击“刷新列表”重新查询。'

const props = defineProps<{ source: CollectSource }>()

const batchEditing = ref<CollectPoint[] | null>(null)
const httpMappingOpen = ref(false)
const detail = ref<CollectPoint | null>(null)
const detailSample = computed(() =>
  detail.value === null
    ? undefined
    : live.samples.value.get(detail.value.node_key),
)
/** 通道中断或缺少心跳时保留最后读数；来源状态随每帧送达。 */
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

const COLUMNS = computed(() => nodeTableColumns(canManage.value))

const sourceId = computed(() => props.source.id)
const sourceProtocol = computed(() => props.source.protocol)
const view = useViewMode(`collect-points-${sourceProtocol.value}`)

const { keyword, status, setStatus, list, emptyState } = usePointList(
  () => sourceId.value,
  () => props.source.protocol,
)

const live = useLiveValues(sourceId)
const ops = usePointOps(() => sourceId.value)
const editing = usePointEditing(ops, () => list.reload())
const archive = useArchiveOps(() => list.reload())
const removal = useForceDelete<CollectPoint>(
  (point, force) => collect.deletePoint(point.id, force),
  (_point, message) => `${message}。强制删除会使这些引用失效。`,
  () => list.reload(),
)
const batchRemoval = useForceDelete<readonly CollectPoint[]>(
  (points, force) =>
    collect.deletePoints(
      points.map((point) => point.id),
      force,
    ),
  (_points, message) => `${message}。强制删除会使这些引用失效。`,
  () => list.reload(),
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

async function afterImport(): Promise<void> {
  await list.reload()
}

/** 供父页在「浏览树导入完成」后刷新当前页。 */
async function reload(): Promise<void> {
  await list.reload()
}

function openBatchEdit(): void {
  batchEditing.value = selectedRows.value
}

function selectPage(): void {
  archive.selectAll(list.items.value.map((one) => one.id))
}

defineExpose({ reload })

// 换源要清多选；搜索词与重拉由 usePointList 自己管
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
  <DtCard icon="table" title="点位" class="flex min-h-0 flex-col">
    <template #actions>
      <DtTag v-if="hasPoints" size="sm">
        {{ list.total.value }}
      </DtTag>
    </template>

    <div class="flex min-h-0 flex-1 flex-col gap-3">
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
          minWidth: '83rem',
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

        <!-- ⚠ 这三个单元格的 `block` 不能省：`truncate` 是
             `overflow/text-overflow/white-space` 三件套，而它们对行内盒不生效。
             表格开着 fixedLayout、单元格不再被内容撑开，不截就直接压到相邻列上 -->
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
          <DtTag mono size="sm" class="max-w-full truncate">
            {{ row.code }}
          </DtTag>
        </template>

        <!-- ⚠ 寻址串一律单行截断，绝不换行：它没有空格，换行只能按字符断
             （`break-all`），一条 76 字符的寻址串会把行撑到 200px 以上，一屏就只
             剩两三行。完整值挂在 title 上，卡片视图里也摆得下 -->
        <template #cell-address="{ row }">
          <span class="block truncate font-mono text-xs" :title="row.address">
            {{ row.address }}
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

        <!-- 记录历史开关置灰而非消失（无改点位权限时）：整列藏掉会被误当成
             「不支持归档」 -->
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
              <DtButton
                variant="ghost"
                size="sm"
                icon="settings-2"
                aria-label="点位设置（记录历史 / 归档死区 / 心跳 / 保留期）"
                @click="editing.openEdit(row)"
              />
              <DtButton
                variant="ghost"
                size="sm"
                icon="trash"
                intent="danger"
                aria-label="删除点位"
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
      @imported="afterImport"
    />
    <HttpPointMappingDialog
      v-if="source.protocol === 'http'"
      v-model="httpMappingOpen"
      :source-id="source.id"
      @imported="afterImport"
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

<style scoped lang="scss">
// 操作列贴右：寻址串吃满剩余宽度后表格比窄屏容器宽，不贴右就得横滚到底才找得到写值与删除。
// ⚠ --surface-panel 是半透明的，贴住的格子必须垫一层 --surface-base，否则底下滚过的列会透出来
.node-table :deep(.dt-table th:last-child),
.node-table :deep(.dt-table td:last-child) {
  position: sticky;
  right: 0;
  z-index: 1;
  background:
    linear-gradient(var(--surface-panel), var(--surface-panel)),
    var(--surface-base);
  box-shadow: inset 1px 0 0 var(--border-subtle);
}

.node-table :deep(.dt-table th) {
  z-index: 2;
}

.node-table :deep(.dt-table th:last-child) {
  z-index: 3;
  box-shadow:
    inset 1px 0 0 var(--border-subtle),
    inset 0 -1px 0 var(--border-subtle);
}

.node-table :deep(.dt-table tbody tr:hover td:last-child) {
  background:
    linear-gradient(
      rgba(var(--accent-primary-rgb), 0.04),
      rgba(var(--accent-primary-rgb), 0.04)
    ),
    linear-gradient(var(--surface-panel), var(--surface-panel)),
    var(--surface-base);
}
</style>
