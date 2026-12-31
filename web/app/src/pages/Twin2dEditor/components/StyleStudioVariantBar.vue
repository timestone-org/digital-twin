<script setup lang="ts">
/**
 * @fileoverview 节点样式工作台的状态变体录制条，支持在基准态与各变体间切换、
 * 按预设新建变体并显示当前录制提示与覆盖统计。
 */
import type { Twin2dVariant } from '@dt/twin2d'
import { DtButton, DtIcon, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import {
  STUDIO_VARIANT_PRESETS,
  patchedPrimIds,
  variantDisplayLabel,
} from '../scripts/styleStudioVariants'

// 新建状态变体的预设下拉选项
const PRESET_OPTIONS = STUDIO_VARIANT_PRESETS.map((preset) => ({
  value: preset.key,
  label: `+ ${preset.label}`,
}))

const props = defineProps<{
  variants: readonly Twin2dVariant[]
  recordingId: string
}>()

const emit = defineEmits<{
  record: [variantId: string]
  addPreset: [presetKey: string]
}>()

const activeVariant = computed<Twin2dVariant | null>(
  () => props.variants.find((item) => item.id === props.recordingId) ?? null,
)

const activePatchCount = computed(
  () => patchedPrimIds(activeVariant.value).size,
)

/**
 * 获取指定变体已覆盖的图元数量。
 * @param variant 状态变体定义
 */
function patchCountOf(variant: Twin2dVariant): number {
  return patchedPrimIds(variant).size
}

/**
 * 响应新建变体预设选择事件。
 * @param value 预设标识
 */
function onPickPreset(value: string): void {
  if (value !== '') emit('addPreset', value)
}
</script>

<template>
  <div class="t2vb-wrap" data-test="studio-variant-bar">
    <div class="t2vb-bar" role="toolbar" aria-label="状态变体录制切换">
      <span class="t2vb-caption">外观状态</span>
      <DtButton
        size="xs"
        :variant="recordingId === '' ? 'soft' : 'ghost'"
        :intent="recordingId === '' ? 'primary' : 'neutral'"
        data-test="studio-variant-base"
        @click="emit('record', '')"
      >
        默认态（基准）
      </DtButton>

      <div class="t2vb-pills">
        <DtButton
          v-for="variant in variants"
          :key="variant.id"
          size="xs"
          :variant="recordingId === variant.id ? 'soft' : 'outline'"
          :intent="recordingId === variant.id ? 'warning' : 'neutral'"
          :data-test="`studio-variant-pill-${variant.id}`"
          @click="emit('record', recordingId === variant.id ? '' : variant.id)"
        >
          <span
            v-if="recordingId === variant.id"
            class="t2vb-dot"
            aria-hidden="true"
          />
          <span>{{ variantDisplayLabel(variant) }}</span>
          <span
            v-if="patchCountOf(variant) > 0"
            class="t2vb-count"
            :title="`已覆盖 ${patchCountOf(variant)} 个图元`"
          >
            {{ patchCountOf(variant) }}
          </span>
        </DtButton>
      </div>

      <DtSelect
        class="t2vb-add"
        model-value=""
        :options="PRESET_OPTIONS"
        :display="{ placeholder: '+ 新建变体…' }"
        size="sm"
        aria-label="新建状态变体"
        data-test="studio-variant-preset"
        @update:model-value="onPickPreset"
      />
    </div>

    <div
      v-if="activeVariant !== null"
      class="t2vb-banner"
      role="status"
      data-test="studio-recording-banner"
    >
      <span class="t2vb-dot t2vb-dot--pulse" aria-hidden="true" />
      <DtIcon name="sparkles" :size="12" class="shrink-0" />
      <span class="t2vb-banner-text">
        正在录制「{{ variantDisplayLabel(activeVariant) }}」·
        画布拖动与右侧修改仅记录此变体的差异补丁（不改基准样式）
      </span>
      <span class="t2vb-banner-stat" data-test="studio-recording-stat">
        已覆盖 {{ activePatchCount }} 个图元
      </span>
      <DtButton
        size="xs"
        variant="soft"
        intent="warning"
        icon="close"
        data-test="studio-recording-exit"
        @click="emit('record', '')"
      >
        退出录制
      </DtButton>
    </div>
  </div>
</template>

<style scoped lang="scss">
.t2vb-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
  flex-shrink: 0;
}

.t2vb-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
}

.t2vb-caption {
  font-size: var(--font-size-caption);
  color: var(--text-disabled);
  flex-shrink: 0;
}

.t2vb-pills {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
}

.t2vb-count {
  padding: 0 4px;
  border-radius: 999px;
  background: var(--surface-overlay);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}

.t2vb-add {
  width: 126px;
  flex-shrink: 0;
}

.t2vb-banner {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid var(--state-warning);
  border-radius: var(--radius-sm);
  background: color-mix(
    in srgb,
    var(--state-warning) 12%,
    var(--surface-panel)
  );
  color: var(--text-primary);
  font-size: var(--font-size-caption);
}

.t2vb-banner-text {
  flex: 1;
  min-width: 0;
}

.t2vb-banner-stat {
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
}

.t2vb-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--state-warning);
  flex-shrink: 0;
}

.t2vb-dot--pulse {
  box-shadow: 0 0 0 3px
    color-mix(in srgb, var(--state-warning) 28%, transparent);
}
</style>
