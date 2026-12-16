<script setup lang="ts">
/**
 * @fileoverview 三维空间类型配置字段渲染器：支持 `vec3`、`path3d` 与 `bbox3d`。
 */
import type { EffectPluginConfigField } from '@dt/contracts'
import { DtButton, DtIconButton, DtNumberInput } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{
  field: EffectPluginConfigField
  label: string
  modelValue: unknown
}>()

const emit = defineEmits<{
  'update:modelValue': [value: unknown]
}>()

const vec3Val = computed<readonly [number, number, number]>(() =>
  Array.isArray(props.modelValue) && props.modelValue.length >= 3
    ? [
        Number(props.modelValue[0]) || 0,
        Number(props.modelValue[1]) || 0,
        Number(props.modelValue[2]) || 0,
      ]
    : [0, 0, 0],
)

const pathPoints = computed<readonly (readonly [number, number, number])[]>(
  () => {
    if (!Array.isArray(props.modelValue)) return []
    return props.modelValue
      .filter((pt): pt is unknown[] => Array.isArray(pt) && pt.length >= 3)
      .map((pt) => [Number(pt[0]) || 0, Number(pt[1]) || 0, Number(pt[2]) || 0])
  },
)

function tripleOf(
  val: unknown,
  fb: readonly [number, number, number],
): readonly [number, number, number] {
  return Array.isArray(val) && val.length >= 3
    ? [Number(val[0]) || 0, Number(val[1]) || 0, Number(val[2]) || 0]
    : fb
}

const bboxVal = computed(() => {
  const raw = props.modelValue
  if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) {
    const rec = raw as Record<string, unknown>
    return {
      min: tripleOf(rec.min, [-1, 0, -1]),
      max: tripleOf(rec.max, [1, 2, 1]),
    }
  }
  return {
    min: [-1, 0, -1] as readonly [number, number, number],
    max: [1, 2, 1] as readonly [number, number, number],
  }
})

function updateVec3(axis: 0 | 1 | 2, val: number | undefined): void {
  const next: [number, number, number] = [...vec3Val.value]
  next[axis] = val ?? 0
  emit('update:modelValue', next)
}

function updatePathPoint(
  idx: number,
  axis: 0 | 1 | 2,
  val: number | undefined,
): void {
  const next = pathPoints.value.map((pt) => [...pt])
  const target = next[idx]
  if (target === undefined) return
  target[axis] = val ?? 0
  emit('update:modelValue', next)
}

function addPathPoint(): void {
  const last = pathPoints.value[pathPoints.value.length - 1] ?? [0, 1, 0]
  emit('update:modelValue', [
    ...pathPoints.value.map((p) => [...p]),
    [last[0] + 1, last[1], last[2]],
  ])
}

function removePathPoint(idx: number): void {
  emit(
    'update:modelValue',
    pathPoints.value.filter((_pt, i) => i !== idx).map((p) => [...p]),
  )
}

function updateBbox(
  bound: 'min' | 'max',
  axis: 0 | 1 | 2,
  val: number | undefined,
): void {
  const next = {
    min: [...bboxVal.value.min] as [number, number, number],
    max: [...bboxVal.value.max] as [number, number, number],
  }
  next[bound][axis] = val ?? 0
  emit('update:modelValue', next)
}
</script>

<template>
  <div v-if="field.type === 'vec3'" class="flex flex-col gap-1">
    <span class="dt-spatial__label">{{ label }}</span>
    <div class="grid grid-cols-3 gap-1.5">
      <DtNumberInput
        :model-value="vec3Val[0]"
        label="X"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateVec3(0, $event)"
      />
      <DtNumberInput
        :model-value="vec3Val[1]"
        label="Y"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateVec3(1, $event)"
      />
      <DtNumberInput
        :model-value="vec3Val[2]"
        label="Z"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateVec3(2, $event)"
      />
    </div>
  </div>

  <div v-else-if="field.type === 'path3d'" class="flex flex-col gap-1.5">
    <div class="flex items-center justify-between gap-2">
      <span class="dt-spatial__label"
        >{{ label }}（{{ pathPoints.length }} 点）</span
      >
      <DtButton size="sm" variant="ghost" icon="plus" @click="addPathPoint">
        添加点
      </DtButton>
    </div>
    <div
      v-for="(pt, idx) in pathPoints"
      :key="`pt-${idx}-${pt[0]}-${pt[1]}-${pt[2]}`"
      class="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-1"
    >
      <DtNumberInput
        :model-value="pt[0]"
        label="X"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updatePathPoint(idx, 0, $event)"
      />
      <DtNumberInput
        :model-value="pt[1]"
        label="Y"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updatePathPoint(idx, 1, $event)"
      />
      <DtNumberInput
        :model-value="pt[2]"
        label="Z"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updatePathPoint(idx, 2, $event)"
      />
      <DtIconButton
        icon="trash"
        label="删除路径点"
        variant="ghost"
        intent="danger"
        size="sm"
        :disabled="pathPoints.length <= 2"
        @click="removePathPoint(idx)"
      />
    </div>
  </div>

  <div v-else class="flex flex-col gap-1.5">
    <span class="dt-spatial__label">{{ label }}</span>
    <div class="grid grid-cols-3 gap-1">
      <DtNumberInput
        :model-value="bboxVal.min[0]"
        label="Min X"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('min', 0, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.min[1]"
        label="Min Y"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('min', 1, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.min[2]"
        label="Min Z"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('min', 2, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.max[0]"
        label="Max X"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('max', 0, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.max[1]"
        label="Max Y"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('max', 1, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.max[2]"
        label="Max Z"
        size="sm"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('max', 2, $event)"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-spatial__label {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 500;
}
</style>
