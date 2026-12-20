<script setup lang="ts">
/** @fileoverview 元素显隐与距离淡出规则编辑表单，供多种场景元素检查器共用。 */
import {
  TWIN_FADE_DIRECTIONS,
  type TwinDistanceRule,
  type TwinFadeDirection,
  type TwinVisibilityFade,
  type TwinVisibilityRule,
} from '@dt/twin-config'
import { DtField, DtHelpTip, DtSegmented, DtSlider, DtSwitch } from '@dt/ui'
import { computed } from 'vue'

import DistanceField from './DistanceField.vue'

const props = defineProps<{ modelValue: TwinVisibilityRule }>()

const emit = defineEmits<{ 'update:modelValue': [TwinVisibilityRule] }>()

// 淡出方向显示文案
const FADE_LABELS: Readonly<Record<TwinFadeDirection, string>> = {
  below: '近处淡出',
  above: '远处淡出',
}

const fadeOptions = TWIN_FADE_DIRECTIONS.map((value) => ({
  value,
  label: FADE_LABELS[value],
}))

const fade = computed(() => props.modelValue.fade)

/**
 * 更新显隐规则字段。
 * @param patch 待更新的显隐规则字段
 */
function write(patch: Partial<TwinVisibilityRule>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 开关距离淡出规则。
 * @param on 是否启用淡出
 */
function toggleFade(on: boolean): void {
  write({
    fade: on
      ? { at: { ref: 'orbit', value: 10 }, direction: 'below', opacity: 0.2 }
      : null,
  })
}

/**
 * 更新距离淡出子规则字段。
 * @param patch 待更新的淡出字段
 */
function writeFade(patch: Partial<TwinVisibilityFade>): void {
  if (fade.value === null) return
  write({ fade: { ...fade.value, ...patch } })
}

/**
 * 更新淡出触发阈值。
 * @param next 新的距离阈值规则
 */
function writeFadeAt(next: TwinDistanceRule | null): void {
  if (next !== null) writeFade({ at: next })
}

/**
 * 切换淡出方向。
 * @param next 选中的淡出方向标识
 */
function writeFadeDirection(next: string): void {
  const direction = TWIN_FADE_DIRECTIONS.find((item) => item === next)
  if (direction !== undefined) writeFade({ direction })
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <div class="flex items-center justify-between gap-2">
      <span class="inline-flex items-center gap-1 text-xs text-text-secondary">
        初始可见
        <DtHelpTip
          label="初始可见说明"
          text="大屏运行时按初始可见性和距离规则显示元素。编辑视口里的显隐由左侧眼睛按钮控制。"
        />
      </span>
      <DtSwitch
        :model-value="modelValue.visible"
        aria-label="初始可见"
        size="sm"
        @update:model-value="write({ visible: $event })"
      />
    </div>

    <DistanceField
      :model-value="modelValue.hideBelow"
      label="近于此距离隐藏"
      :fallback="5"
      @update:model-value="write({ hideBelow: $event })"
    />
    <DistanceField
      :model-value="modelValue.hideAbove"
      label="远于此距离隐藏"
      :fallback="50"
      @update:model-value="write({ hideAbove: $event })"
    />

    <div class="flex flex-col gap-1.5">
      <div class="flex items-center justify-between gap-2">
        <span
          class="inline-flex items-center gap-1 text-xs text-text-secondary"
        >
          距离淡出
          <DtHelpTip
            label="距离淡出说明"
            text="相机距离低于“近处淡出”阈值或高于“远处淡出”阈值时，元素切换到设定透明度。同时命中隐藏规则时直接隐藏。"
          />
        </span>
        <DtSwitch
          :model-value="fade !== null"
          aria-label="距离淡出"
          size="sm"
          @update:model-value="toggleFade"
        />
      </div>
      <template v-if="fade !== null">
        <DtSegmented
          :model-value="fade.direction"
          :options="fadeOptions"
          aria-label="淡出方向"
          size="sm"
          @update:model-value="writeFadeDirection"
        />
        <DistanceField
          :model-value="fade.at"
          label="淡出阈值"
          required
          @update:model-value="writeFadeAt"
        />
        <DtField
          v-slot="{ id }"
          label="淡出后不透明度"
          help="范围为 0 到 1。此系数与部件原有不透明度相乘，例如原有 0.8、淡出设为 0.5 时，最终为 0.4。"
          size="sm"
        >
          <DtSlider
            :id="id"
            :model-value="fade.opacity"
            :range="{ min: 0, max: 1, step: 0.05 }"
            show-value
            @update:model-value="writeFade({ opacity: $event })"
          />
        </DtField>
      </template>
    </div>
  </div>
</template>
