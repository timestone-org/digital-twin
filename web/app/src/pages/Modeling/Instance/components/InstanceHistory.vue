<script setup lang="ts">
/** @fileoverview 单个模型的训练历史和可部署版本。 */
import type {
  DtDataColumn,
  ModelingRunSummary,
  ModelingVersionSummary,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtCard, DtDataView, DtTag } from '@dt/ui'
import { RouterLink } from 'vue-router'
import PermGuard from '@/components/PermGuard.vue'
import { formatDateTime } from '@/utils/datetime'
import { useViewMode } from '@/composables/useViewMode'
import { runIntent, runLabel } from '../../scripts/instancePresentation'
const runView = useViewMode('instance-training-history')
const versionView = useViewMode('instance-model-versions')
const props = defineProps<{
  id: string
  runs: ModelingRunSummary[]
  versions: ModelingVersionSummary[]
  totals: { runs: number; versions: number }
  busy: boolean
  isTraining?: boolean
}>()
const emit = defineEmits<{
  refresh: []
  optimize: [run: ModelingRunSummary]
  publish: [run: ModelingRunSummary]
  deploy: [version: ModelingVersionSummary]
}>()
/**
 * 判断指定训练记录是否已发布模型版本。
 * @param row 训练记录摘要
 */
function isPublished(row: ModelingRunSummary): boolean {
  if (row.published_version_id !== undefined)
    return row.published_version_id !== null
  return props.versions.some((version) => version.run_id === row.id)
}
// 训练记录表格列定义
const RUN_COLUMNS: readonly DtDataColumn[] = [
  { key: 'created_at', label: '训练时间', width: '11rem', card: 'title' },
  { key: 'status', label: '状态', width: '6.5rem', card: 'meta' },
  { key: 'error_text', label: '结果说明' },
  {
    key: 'actions',
    label: '操作',
    width: '20rem',
    align: 'right',
    card: 'actions',
  },
]
// 模型版本表格列定义
const VERSION_COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '模型版本', card: 'title' },
  { key: 'algo', label: '算法', width: '10rem', card: 'meta' },
  { key: 'is_servable', label: '版本状态', width: '12rem' },
  {
    key: 'actions',
    label: '操作',
    width: '7rem',
    align: 'right',
    card: 'actions',
  },
]
</script>
<template>
  <DtCard
    icon="table"
    title="训练记录"
    :subtitle="`每次训练保留独立的参数快照与结果。显示最近 20 次，共 ${totals.runs} 次。`"
    padding="sm"
    class="flex flex-col gap-3"
  >
    <template #actions>
      <DtButton
        variant="outline"
        intent="neutral"
        size="sm"
        icon="refresh-cw"
        @click="emit('refresh')"
      >
        刷新状态
      </DtButton>
    </template>

    <DtDataView
      v-model:view="runView"
      :columns="RUN_COLUMNS"
      :rows="runs"
      :layout="{ fixedLayout: true, fill: false, minWidth: '48rem' }"
      :empty="{
        title: '尚未训练',
        hint: '保存参数后，点击页面右上方的开始训练。',
      }"
    >
      <template #summary
        >共 {{ totals.runs }} 次 · 显示 {{ runs.length }} 次</template
      >
      <template #cell-created_at="{ row }">
        {{ formatDateTime(row.created_at) }}
      </template>

      <template #cell-error_text="{ row }">{{
        row.error_text || '—'
      }}</template>
      <template #cell-status="{ row }">
        <DtTag :intent="runIntent(row.status)" size="sm">
          {{ runLabel(row.status) }}
        </DtTag>
      </template>

      <template #cell-actions="{ row }">
        <div class="flex items-center justify-end gap-1">
          <RouterLink
            v-slot="{ navigate }"
            :to="`/modeling/pipelines/${id}?run_id=${row.id}`"
            custom
          >
            <DtButton size="sm" variant="ghost" @click="navigate">
              查看结果
            </DtButton>
          </RouterLink>

          <PermGuard :codes="[PERMISSION_CODES.modelingRun]">
            <DtButton
              size="sm"
              variant="ghost"
              :disabled="busy || isTraining"
              @click="emit('optimize', row)"
            >
              基于此配置优化
            </DtButton>
          </PermGuard>

          <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
            <DtButton
              v-if="row.status === 'succeeded' && !isPublished(row)"
              size="sm"
              variant="ghost"
              :disabled="busy"
              @click="emit('publish', row)"
            >
              发布版本
            </DtButton>
          </PermGuard>
        </div>
      </template>
    </DtDataView>
  </DtCard>

  <DtCard
    icon="table"
    title="模型版本"
    :subtitle="`成功训练后发布版本，再创建对外服务。显示最近 20 个版本，共 ${totals.versions} 个。`"
    padding="sm"
    class="flex flex-col gap-3"
  >
    <DtDataView
      v-model:view="versionView"
      :columns="VERSION_COLUMNS"
      :rows="versions"
      :layout="{ fixedLayout: true, fill: false, minWidth: '44rem' }"
      :empty="{
        title: '暂无模型版本',
        hint: '训练成功后，在训练记录中发布模型版本。',
      }"
    >
      <template #summary>
        共 {{ totals.versions }} 个版本 · 显示 {{ versions.length }} 个
      </template>
      <template #cell-name="{ row }">
        <span class="block truncate" :title="`${row.name} · v${row.version}`">
          {{ row.name }} · v{{ row.version }}
        </span>
      </template>

      <template #cell-algo="{ row }">
        <DtTag mono size="sm" class="max-w-full" :title="row.algo">
          <span class="min-w-0 truncate leading-normal">{{ row.algo }}</span>
        </DtTag>
      </template>
      <template #cell-is_servable="{ row }">
        <DtTag
          size="sm"
          :intent="row.is_servable ? 'success' : 'danger'"
          :title="row.unservable_reason ?? ''"
        >
          {{ row.is_servable ? '可部署' : row.unservable_reason || '不可部署' }}
        </DtTag>
      </template>

      <template #cell-actions="{ row }">
        <div class="flex items-center justify-end gap-1">
          <PermGuard :codes="[PERMISSION_CODES.modelingPublish]">
            <DtButton
              size="sm"
              variant="ghost"
              :disabled="!row.is_servable"
              @click="emit('deploy', row)"
            >
              部署
            </DtButton>
          </PermGuard>
        </div>
      </template>
    </DtDataView>
  </DtCard>
</template>
