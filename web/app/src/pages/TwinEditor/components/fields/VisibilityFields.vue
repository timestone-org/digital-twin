<script setup lang="ts">
/**
 * @fileoverview 显隐与淡出规则，部件/锚点/信息牌/箭头/能量流五种检查器共用。
 *
 * ⚠ 这里配的距离规则**在编辑视口里不生效**（`TwinVisibilityRule` 的注释）：
 * 编辑时镜头到处飞，套上规则会让人「刚配好的东西一转镜头就不见了」。
 * 「初始可见」也只管运行态；编辑视口由左栏眼睛独立控制。
 */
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

const FADE_LABELS: Readonly<Record<TwinFadeDirection, string>> = {
  below: '近处淡出',
  above: '远处淡出',
}

const fadeOptions = TWIN_FADE_DIRECTIONS.map((value) => ({
  value,
  label: FADE_LABELS[value],
}))

const fade = computed(() => props.modelValue.fade)

function write(patch: Partial<TwinVisibilityRule>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

function toggleFade(on: boolean): void {
  write({
    fade: on
      ? { at: { ref: 'orbit', value: 10 }, direction: 'below', opacity: 0.2 }
      : null,
  })
}

function writeFade(patch: Partial<TwinVisibilityFade>): void {
  if (fade.value === null) return
  write({ fade: { ...fade.value, ...patch } })
}

function writeFadeAt(next: TwinDistanceRule | null): void {
  // 淡出必须有阈值，关不掉；开关整条淡出用上面的 toggleFade
  if (next !== null) writeFade({ at: next })
}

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
