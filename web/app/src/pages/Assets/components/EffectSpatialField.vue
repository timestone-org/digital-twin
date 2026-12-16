<script setup lang="ts">
/**
 * @fileoverview 三维空间类型配置字段渲染器：支持 `vec3`、`path3d` 与 `bbox3d`。
 */
import type { EffectPluginConfigField } from '@dt/contracts'
import { DtButton, DtHelpTip, DtIconButton, DtNumberInput } from '@dt/ui'
import { computed, ref, watch } from 'vue'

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

let nextPathRowId = 1
const pathRowIds = ref<number[]>([])

watch(
  () => pathPoints.value.length,
  (len) => {
    while (pathRowIds.value.length < len) {
      pathRowIds.value.push(nextPathRowId++)
    }
    if (pathRowIds.value.length > len) {
      pathRowIds.value.splice(len)
    }
  },
  { immediate: true },
)

const minPathPoints = computed(() => props.field.minPoints ?? 2)

function addPathPoint(): void {
  const last = pathPoints.value[pathPoints.value.length - 1] ?? [0, 1, 0]
  pathRowIds.value.push(nextPathRowId++)
  emit('update:modelValue', [
    ...pathPoints.value.map((p) => [...p]),
    [last[0] + 1, last[1], last[2]],
  ])
}

function removePathPoint(idx: number): void {
  pathRowIds.value.splice(idx, 1)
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
  <fieldset v-if="field.type === 'vec3'" class="dt-spatial__group">
    <legend class="dt-spatial__legend">
      <span class="dt-spatial__label">{{ label }}</span>
      <DtHelpTip v-if="field.help" :label="field.label" :text="field.help" />
    </legend>
    <div class="grid grid-cols-3 gap-1.5">
      <DtNumberInput
        :model-value="vec3Val[0]"
        label="X"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateVec3(0, $event)"
      />
      <DtNumberInput
        :model-value="vec3Val[1]"
        label="Y"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateVec3(1, $event)"
      />
      <DtNumberInput
        :model-value="vec3Val[2]"
        label="Z"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateVec3(2, $event)"
      />
    </div>
  </fieldset>

  <fieldset v-else-if="field.type === 'path3d'" class="dt-spatial__group">
    <legend class="dt-spatial__legend dt-spatial__legend--between">
      <span class="flex items-center gap-1.5">
        <span class="dt-spatial__label"
          >{{ label }}（{{ pathPoints.length }} 点）</span
        >
        <DtHelpTip v-if="field.help" :label="field.label" :text="field.help" />
      </span>
      <DtButton size="sm" variant="ghost" icon="plus" @click="addPathPoint">
        添加点
      </DtButton>
    </legend>
    <div
      v-for="(pt, idx) in pathPoints"
      :key="pathRowIds[idx] ?? idx"
      class="grid grid-cols-[1fr_1fr_1fr_auto] items-end gap-1"
    >
      <DtNumberInput
        :model-value="pt[0]"
        label="X"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updatePathPoint(idx, 0, $event)"
      />
      <DtNumberInput
        :model-value="pt[1]"
        label="Y"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updatePathPoint(idx, 1, $event)"
      />
      <DtNumberInput
        :model-value="pt[2]"
        label="Z"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updatePathPoint(idx, 2, $event)"
      />
      <DtIconButton
        icon="trash"
        label="删除路径点"
        variant="ghost"
        intent="danger"
        size="sm"
        :disabled="pathPoints.length <= minPathPoints"
        @click="removePathPoint(idx)"
      />
    </div>
  </fieldset>

  <fieldset v-else class="dt-spatial__group">
    <legend class="dt-spatial__legend">
      <span class="dt-spatial__label">{{ label }}</span>
      <DtHelpTip v-if="field.help" :label="field.label" :text="field.help" />
    </legend>
    <div class="grid grid-cols-3 gap-1">
      <DtNumberInput
        :model-value="bboxVal.min[0]"
        label="Min X"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('min', 0, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.min[1]"
        label="Min Y"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('min', 1, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.min[2]"
        label="Min Z"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('min', 2, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.max[0]"
        label="Max X"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('max', 0, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.max[1]"
        label="Max Y"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('max', 1, $event)"
      />
      <DtNumberInput
        :model-value="bboxVal.max[2]"
        label="Max Z"
        size="sm"
        :steppers="false"
        :range="{ min: -10000, max: 10000, step: 0.1 }"
        @update:model-value="updateBbox('max', 2, $event)"
      />
    </div>
  </fieldset>
</template>

<style scoped lang="scss">
.dt-spatial__group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.dt-spatial__legend {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0;

  &--between {
    width: 100%;
    justify-content: space-between;
  }
}

.dt-spatial__label {
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 500;
}
</style>
