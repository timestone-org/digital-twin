<script setup lang="ts">
/** @fileoverview 距离阈值与参考系字段编辑器，支持启用开关与当前距离测量。 */
import {
  TWIN_DISTANCE_REFS,
  measuredThreshold,
  type TwinDistanceRef,
  type TwinDistanceRule,
} from '@dt/twin-config'
import {
  DtButton,
  DtHelpTip,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  useToast,
} from '@dt/ui'
import { computed } from 'vue'

import { useTwinMeasure } from '../../scripts/twinMeasure'

const props = defineProps<{
  modelValue: TwinDistanceRule | null
  label: string
  required?: boolean
  /** 启用开关时的默认阈值。 */
  fallback?: number
}>()

const emit = defineEmits<{ 'update:modelValue': [TwinDistanceRule | null] }>()

const toast = useToast()
const measure = useTwinMeasure()

// 距离参考系显示文案
const REF_LABELS: Readonly<Record<TwinDistanceRef, string>> = {
  orbit: '到轨道中心',
  self: '到本元素',
  'part-center': '到部件中心',
}

// 各参考系测量失败提示文案
const REF_REASONS: Readonly<Record<TwinDistanceRef, string>> = {
  orbit: '模型尚未加载完成',
  self: '无法确定元素位置，请检查锚点引用及能量流路径',
  'part-center': '当前对象不是部件，无法使用部件中心作为距离参考',
}

const options = TWIN_DISTANCE_REFS.map((value) => ({
  value,
  label: REF_LABELS[value],
}))

const enabled = computed(() => props.modelValue !== null)

/**
 * 切换距离限制的启用状态。
 * @param on 是否启用距离限制
 */
function toggle(on: boolean): void {
  emit(
    'update:modelValue',
    on ? { ref: 'orbit', value: props.fallback ?? 10 } : null,
  )
}

/**
 * 更新距离阈值数值。
 * @param next 新的距离阈值
 */
function writeValue(next: number | undefined): void {
  if (props.modelValue === null) return
  emit('update:modelValue', { ...props.modelValue, value: next ?? 0 })
}

/**
 * 更新距离参考系。
 * @param next 目标参考系
 */
function writeRef(next: string): void {
  if (props.modelValue === null) return
  const ref = TWIN_DISTANCE_REFS.find((item) => item === next)
  if (ref === undefined) return
  emit('update:modelValue', { ...props.modelValue, ref })
}

/** 测量当前相机距离并填入阈值。 */
function fillMeasured(): void {
  const rule = props.modelValue
  if (rule === null) return
  const distance = measure(rule.ref)
  const value = distance === null ? null : measuredThreshold(distance)
  if (value === null) {
    toast.error(
      `无法测量${REF_LABELS[rule.ref]}的距离：${REF_REASONS[rule.ref]}`,
    )
    return
  }
  emit('update:modelValue', { ...rule, value })
}
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <span class="text-xs text-text-secondary">{{ label }}</span>
      <DtSwitch
        v-if="!required"
        :model-value="enabled"
        :aria-label="label"
        size="sm"
        @update:model-value="toggle"
      />
    </div>
    <div v-if="modelValue !== null" class="distance-field__controls">
      <DtSelect
        :model-value="modelValue.ref"
        :options="options"
        label="参考系"
        :aria-label="`${label} 参考系`"
        size="sm"
        @update:model-value="writeRef"
      >
        <template #label-extra>
          <DtHelpTip
            :label="`${label}参考系说明`"
            text="从相机量到所选目标。轨道中心是镜头的注视点，本元素是当前元素的位置。部件中心是所选部件的包围盒中心，仅适用于部件。切换参考系后，可用尺子重新获取当前距离。"
          />
        </template>
      </DtSelect>
      <DtNumberInput
        :model-value="modelValue.value"
        :range="{ min: 0, step: 0.5 }"
        label="距离阈值"
        :aria-label="`${label} 阈值`"
        size="sm"
        :steppers="false"
        @update:model-value="writeValue"
      >
        <template #actions>
          <DtButton
            variant="soft"
            intent="neutral"
            size="sm"
            icon="ruler"
            :aria-label="`${label} 获取当前距离`"
            :title="`获取当前${REF_LABELS[modelValue.ref]}的距离`"
            @click="fillMeasured"
          />
        </template>
      </DtNumberInput>
    </div>
  </div>
</template>

<style scoped lang="scss">
.distance-field__controls {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 8rem), 1fr));
  align-items: start;
  gap: 0.5rem;
  > * {
    min-width: 0;
  }
}
</style>
