<script setup lang="ts">
/**
 * @fileoverview 节点样式预览组件，支持切换交互态、状态、尺寸及示例读数以查看样式渲染效果。
 */
import { TWIN_2D_STATES, TWIN_2D_STATUSES, Twin2dNodeBox } from '@dt/twin2d'
import type {
  Twin2dNodeSize,
  Twin2dNodeStyle,
  Twin2dState,
  Twin2dStatus,
} from '@dt/twin2d'
import { DtButton, DtNumberInput, DtSegmented, DtSelect } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import { enumOptions } from '../scripts/inspectorFields'
import {
  TWIN_2D_PREVIEW_SAMPLE,
  TWIN_2D_PREVIEW_STATE_LABELS,
  TWIN_2D_PREVIEW_STATUS_LABELS,
  twin2dPreviewFit,
  twin2dPreviewShots,
} from '../scripts/stylePreview'

const MAX_ZOOM = 3 // 缩略框最大放大倍数

const DEFAULT_BOX: Twin2dNodeSize = { w: 208, h: 132 } // 预览框默认宽高（px）

const SIZE_RANGE = { min: 1, step: 1, precision: 0 } // 预览尺寸输入范围

const SAMPLE_RANGE = { step: 1 } // 示例读数输入步长

const STATUS_INHERIT = '' // 跟随样式默认状态的枚举值

// 预览状态下拉选项
const STATUS_OPTIONS = [
  { value: STATUS_INHERIT, label: '跟样式缺省' },
  ...enumOptions(TWIN_2D_STATUSES, TWIN_2D_PREVIEW_STATUS_LABELS),
]

// 预览尺寸模式选项
const SIZE_OPTIONS = [
  { value: 'style', label: '样式缺省' },
  { value: 'custom', label: '自定义' },
]

const props = defineProps<{
  /** 当下生效的那一份样式（文档 ∪ 预置库，调用方解析好）。 */
  nodeStyle: Twin2dNodeStyle
  /** 预览框的边长（CSS 像素）。 */
  box?: Twin2dNodeSize
  /** 只画一张缩略图，那排开关整个不出。 */
  compact?: boolean
}>()

const box = computed<Twin2dNodeSize>(() => props.box ?? DEFAULT_BOX)
const compact = computed(() => props.compact ?? false)

const states = ref<Twin2dState[]>([])
const status = ref<string>(STATUS_INHERIT)
const sizeMode = ref<string>('style')
const sample = ref<number | undefined>(TWIN_2D_PREVIEW_SAMPLE)
const custom = ref<Twin2dNodeSize>({ ...DEFAULT_BOX })

watch(
  () => props.nodeStyle.id,
  () => {
    custom.value = { ...props.nodeStyle.size }
  },
  { immediate: true },
)

const sizeOverride = computed<Twin2dNodeSize | null>(() =>
  sizeMode.value === 'custom' ? custom.value : null,
)

const shots = computed(() =>
  twin2dPreviewShots(props.nodeStyle, {
    size: sizeOverride.value,
    flipped: states.value.includes('flipped'),
    sample: sample.value ?? null,
  }),
)

const statusOverride = computed<Twin2dStatus | null>(
  () => TWIN_2D_STATUSES.find((item) => item === status.value) ?? null,
)

/**
 * 这一档交互态开着没有。
 * @param state 五档之一
 */
function isOn(state: Twin2dState): boolean {
  return states.value.includes(state)
}

/**
 * 开关一档交互态。
 * @param state 五档之一
 */
function toggle(state: Twin2dState): void {
  states.value = isOn(state)
    ? states.value.filter((item) => item !== state)
    : [...states.value, state]
}

/**
 * 换一档状态；认不出的取值退回「跟样式缺省」。
 * @param value 下拉给回来的裸字符串
 */
function setStatus(value: string): void {
  status.value =
    TWIN_2D_STATUSES.find((item) => item === value) ?? STATUS_INHERIT
}

/**
 * 切换预览尺寸来源模式。
 * @param value 尺寸模式值
 */
function setSizeMode(value: string): void {
  const found = SIZE_OPTIONS.find((item) => item.value === value)
  if (found === undefined) return
  if (found.value === 'custom') custom.value = { ...props.nodeStyle.size }
  sizeMode.value = found.value
}

/**
 * 改自定义尺寸的一轴，另一轴原样带着。
 * @param axis 动的是哪一轴
 * @param value 新值；空框退回样式缺省
 */
function setCustom(axis: 'w' | 'h', value: number | undefined): void {
  const fallback = props.nodeStyle.size[axis]
  custom.value =
    axis === 'w'
      ? { ...custom.value, w: value ?? fallback }
      : { ...custom.value, h: value ?? fallback }
}
</script>

<template>
  <div class="flex flex-col gap-2" data-test="style-preview">
    <div
      class="t2sp-stage"
      :style="{ '--t2sp-w': `${box.w}px`, '--t2sp-h': `${box.h}px` }"
      data-test="style-preview-stage"
    >
      <span
        v-for="shot in shots"
        :key="shot.node.id"
        class="t2sp-fit"
        :style="twin2dPreviewFit(box, shot.size, MAX_ZOOM)"
      >
        <Twin2dNodeBox
          :node="shot.node"
          :node-style="nodeStyle"
          :status="statusOverride"
          :states="states"
          :slot-values="shot.slots"
          :read-slot="shot.readSlot"
        />
      </span>
    </div>
    <span class="t2sp-size" data-test="style-preview-size">
      {{ shots[0]?.size.w ?? nodeStyle.size.w }} ×
      {{ shots[0]?.size.h ?? nodeStyle.size.h }}
    </span>

    <div v-if="!compact" class="flex flex-col gap-2">
      <div class="flex flex-wrap gap-1" data-test="style-preview-states">
        <DtButton
          v-for="state in TWIN_2D_STATES"
          :key="state"
          size="xs"
          :pressed="isOn(state)"
          :data-test="`style-preview-state-${state}`"
          @click="toggle(state)"
        >
          {{ TWIN_2D_PREVIEW_STATE_LABELS[state] }}
        </DtButton>
      </div>

      <DtSelect
        :model-value="status"
        :options="STATUS_OPTIONS"
        label="状态"
        hint="数据线上的状态覆盖，看的是状态变体与状态点"
        size="sm"
        data-test="style-preview-status"
        @update:model-value="setStatus"
      />

      <DtSegmented
        :model-value="sizeMode"
        :options="SIZE_OPTIONS"
        size="sm"
        block
        aria-label="预览尺寸"
        data-test="style-preview-size-mode"
        @update:model-value="setSizeMode"
      />

      <div v-if="sizeMode === 'custom'" class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="custom.w"
          :range="SIZE_RANGE"
          label="宽"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="style-preview-w"
          @update:model-value="setCustom('w', $event)"
        />
        <DtNumberInput
          :model-value="custom.h"
          :range="SIZE_RANGE"
          label="高"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="style-preview-h"
          @update:model-value="setCustom('h', $event)"
        />
      </div>

      <DtNumberInput
        :model-value="sample"
        :range="SAMPLE_RANGE"
        label="示例读数"
        hint="清空 = 每个槽位都出自己的占位符；配了词表的槽固定取表里头一档"
        size="sm"
        :steppers="false"
        data-test="style-preview-sample"
        @update:model-value="sample = $event"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.t2sp-stage {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: var(--t2sp-h);
  min-width: var(--t2sp-w);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
}

.t2sp-fit {
  position: absolute;
  top: 50%;
  left: 50%;
}

.t2sp-size {
  align-self: flex-end;
  margin-top: -4px;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
  pointer-events: none;
}
</style>
