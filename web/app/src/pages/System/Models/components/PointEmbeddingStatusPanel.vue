<script setup lang="ts">
/**
 * @fileoverview 点位智能搜索向量索引状态与手动重新生成控制条。
 */
import { computed } from 'vue'
import type {
  PointEmbeddingIndexState,
  PointEmbeddingModel,
  PointEmbeddingRebuildMode,
  PointEmbeddingStatus,
} from '@dt/contracts'
import { DtButton, DtIconButton, DtNotice, DtTag } from '@dt/ui'

const props = withDefaults(
  defineProps<{
    status: PointEmbeddingStatus
    canManage: boolean
    isRebuilding?: boolean
    compact?: boolean
  }>(),
  { isRebuilding: false, compact: false },
)

const emit = defineEmits<{
  rebuild: [mode: PointEmbeddingRebuildMode]
  refresh: []
}>()

// 索引状态显示文案
const STATUS_LABELS: Record<PointEmbeddingIndexState, string> = {
  ready: '向量已就绪',
  rebuilding: '向量生成中',
  needs_rebuild: '待重新生成',
  unconfigured: '未配置',
  unavailable: '暂不可用',
}

// 索引状态标签语义
const STATUS_INTENTS: Record<
  PointEmbeddingIndexState,
  'success' | 'info' | 'warning' | 'neutral'
> = {
  ready: 'success',
  rebuilding: 'info',
  needs_rebuild: 'warning',
  unconfigured: 'neutral',
  unavailable: 'warning',
}

const progressPercent = computed(() => {
  if (props.status.total_points <= 0)
    return props.status.status === 'ready' ? 100 : 0
  return Math.min(
    100,
    Math.round((props.status.indexed_points / props.status.total_points) * 100),
  )
})

const canTriggerFull = computed(
  () =>
    props.canManage &&
    props.status.configured !== null &&
    props.status.status !== 'unavailable' &&
    props.status.status !== 'unconfigured' &&
    !(props.status.status === 'rebuilding' && props.status.failed_points === 0),
)

const canRetryFailed = computed(
  () =>
    props.canManage &&
    props.status.status === 'rebuilding' &&
    props.status.failed_points > 0,
)

/**
 * 格式化向量模型名称与维数显示文本。
 * @param model 模型信息
 */
function formatModel(model: PointEmbeddingModel | null): string {
  if (model === null) return '未记录'
  const head = [model.provider_name, model.model_name]
    .filter((part): part is string => Boolean(part))
    .join(' / ')
  const base = head || '已配置'
  const dims = model.dimensions !== null ? `（${model.dimensions} 维）` : ''
  return `${base}${dims}`
}
</script>

<template>
  <div
    class="point-embed-panel"
    :class="{ 'point-embed-panel--compact': compact }"
    data-test="point-embedding-panel"
  >
    <div class="point-embed-panel__header">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <span class="text-xs font-medium text-text-title">点位向量索引</span>
        <DtTag :intent="STATUS_INTENTS[status.status]" size="sm">
          {{ STATUS_LABELS[status.status] }}
        </DtTag>
        <span class="text-2xs text-text-secondary">
          已生成 {{ status.indexed_points }} / {{ status.total_points }}
          <template v-if="status.pending_points > 0">
            · 待处理 {{ status.pending_points }}
          </template>
          <template v-if="status.failed_points > 0">
            · 失败 {{ status.failed_points }}
          </template>
        </span>
      </div>

      <div class="flex shrink-0 flex-wrap items-center gap-1.5">
        <DtIconButton
          variant="ghost"
          intent="neutral"
          size="sm"
          icon="refresh-cw"
          label="刷新向量状态"
          @click="emit('refresh')"
        />
        <DtButton
          v-if="canRetryFailed"
          size="sm"
          variant="outline"
          :loading="Boolean(props.isRebuilding)"
          @click="emit('rebuild', 'retry_failed')"
        >
          重试失败点位
        </DtButton>
        <DtButton
          v-if="canManage && status.configured !== null"
          size="sm"
          :variant="status.is_rebuild_required ? 'solid' : 'outline'"
          icon="refresh-cw"
          :loading="
            Boolean(props.isRebuilding) ||
            (status.status === 'rebuilding' && status.failed_points === 0)
          "
          :disabled="!canTriggerFull || Boolean(props.isRebuilding)"
          data-test="rebuild-point-embeddings-btn"
          @click="emit('rebuild', 'full')"
        >
          {{
            status.status === 'rebuilding' && status.failed_points === 0
              ? '向量生成中'
              : '重新生成向量'
          }}
        </DtButton>
      </div>
    </div>

    <div
      v-if="
        status.total_points > 0 &&
        (status.status === 'rebuilding' || status.status === 'ready')
      "
      class="point-embed-panel__bar"
      role="progressbar"
      :aria-valuenow="progressPercent"
      aria-valuemin="0"
      aria-valuemax="100"
    >
      <div
        class="point-embed-panel__fill"
        :style="{ width: `${progressPercent}%` }"
      />
    </div>

    <div class="flex flex-wrap gap-x-4 gap-y-1 text-2xs text-text-secondary">
      <span v-if="status.configured !== null">
        目标模型：{{ formatModel(status.configured)
        }}{{ status.configured.is_fallback ? '（沿用知识库文档嵌入）' : '' }}
      </span>
      <span v-if="status.is_rebuild_required">
        当前向量来源：{{
          status.active !== null
            ? formatModel(status.active)
            : status.active_indexed_points > 0
              ? `旧模型（${status.active_indexed_points} 个点位）`
              : '尚未生成'
        }}
      </span>
    </div>

    <DtNotice
      v-if="status.note"
      :intent="
        status.is_rebuild_required || status.status === 'unavailable'
          ? 'warning'
          : 'info'
      "
    >
      {{ status.note }}
    </DtNotice>
  </div>
</template>

<style scoped lang="scss">
.point-embed-panel {
  display: grid;
  gap: 0.5rem;
  padding: 0.625rem 0.75rem;
  border: 1px dashed var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
}

.point-embed-panel--compact {
  padding: 0.5rem 0.625rem;
}

.point-embed-panel__header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}

.point-embed-panel__bar {
  height: 0.375rem;
  width: 100%;
  overflow: hidden;
  border-radius: var(--radius-pill);
  background: var(--surface-sunken);
}

.point-embed-panel__fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--accent-primary);
  transition: width var(--motion-enter) ease;
}
</style>
