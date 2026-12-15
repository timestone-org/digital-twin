<script setup lang="ts">
/**
 * @fileoverview 单个模型特效变量的联动控制卡：默认 / 固定值 / 点位绑定与线性映射。
 */
import type { BindingPayload, ModelEffectVariable } from '@dt/contracts'
import {
  TWIN_MODEL_EFFECT_VAR_MODES,
  modelEffectRowFieldKey,
  resolveModelEffectScalar,
  type TwinModelEffectVarControl,
} from '@dt/twin-config'
import { DtButton, DtNotice, DtNumberInput, DtSelect, DtTag } from '@dt/ui'
import { computed } from 'vue'

import { defaultScalarOf } from '../../scripts/effectHelpers'

const props = defineProps<{
  control: TwinModelEffectVarControl
  rowIndex: number
  spec?: ModelEffectVariable | undefined
  bindings: readonly BindingPayload[]
  liveValue: unknown
  simulatedValue?: number | undefined
  isDirty: boolean
}>()

const emit = defineEmits<{
  update: [TwinModelEffectVarControl]
  pick: [fieldKey: string]
  drop: [fieldKey: string]
}>()

const modeOptions = [
  { value: 'default', label: '跟随特效默认' },
  { value: 'static', label: '固定数值' },
  { value: 'point', label: '点位联动' },
]

const fieldKey = computed(() => modelEffectRowFieldKey(props.rowIndex))
const bound = computed(() =>
  props.bindings.find((item) => item.fieldKey === fieldKey.value),
)
const label = computed(() => props.spec?.label ?? props.control.key)
const unit = computed(() => props.spec?.unit ?? '')
const defaultNum = computed(() =>
  props.spec === undefined ? 0 : defaultScalarOf(props.spec),
)
const effectiveValue = computed(() => {
  if (props.simulatedValue !== undefined) return props.simulatedValue
  return resolveModelEffectScalar(
    props.control,
    props.liveValue,
    defaultNum.value,
  )
})
const valueRange = computed(() => ({
  min: props.spec?.min ?? -1e6,
  max: props.spec?.max ?? 1e6,
  step: props.spec?.step ?? 1,
}))

function write(patch: Partial<TwinModelEffectVarControl>): void {
  emit('update', { ...props.control, ...patch })
}

function writeMode(raw: string): void {
  const mode = TWIN_MODEL_EFFECT_VAR_MODES.find((item) => item === raw)
  if (mode !== undefined) write({ mode })
}
</script>

<template>
  <div class="effect-var-row">
    <div class="effect-var-row__head">
      <div class="min-w-0 flex-1">
        <span class="text-xs font-medium text-text-primary">{{ label }}</span>
        <span class="ml-1.5 font-mono text-[11px] text-text-disabled">
          {{ control.key }}
        </span>
      </div>
      <DtTag size="sm" mono>
        {{ Number(effectiveValue.toFixed(2)) }}{{ unit ? ` ${unit}` : '' }}
      </DtTag>
    </div>

    <p v-if="spec?.description" class="m-0 text-[11px] text-text-secondary">
      {{ spec.description }}
    </p>

    <DtSelect
      :model-value="control.mode"
      :options="modeOptions"
      label="控制方式"
      size="sm"
      @update:model-value="writeMode"
    />

    <DtNumberInput
      v-if="control.mode === 'static'"
      :model-value="control.staticValue"
      :range="valueRange"
      :label="unit ? `固定数值（${unit}）` : '固定数值'"
      size="sm"
      @update:model-value="write({ staticValue: $event ?? defaultNum })"
    />

    <template v-else-if="control.mode === 'point'">
      <p class="m-0 break-all text-xs text-text-secondary">
        {{ bound?.nodeKey ?? '尚未绑定点位' }}
      </p>
      <div class="flex flex-wrap gap-1.5">
        <DtButton size="sm" @click="emit('pick', fieldKey)">
          {{ bound ? '更换点位' : '选择点位' }}
        </DtButton>
        <DtButton
          v-if="bound"
          size="sm"
          variant="ghost"
          @click="emit('drop', fieldKey)"
        >
          解除绑定
        </DtButton>
      </div>
      <DtNotice v-if="isDirty && bound" intent="info">
        新绑定保存后开始接收实时数据。
      </DtNotice>
      <div class="effect-var-row__map">
        <DtNumberInput
          :model-value="control.scale"
          :range="{ min: -1000, max: 1000, step: 0.1 }"
          label="比例"
          size="sm"
          @update:model-value="write({ scale: $event ?? 1 })"
        />
        <DtNumberInput
          :model-value="control.offset"
          :range="{ min: -1e5, max: 1e5, step: 0.5 }"
          label="偏移"
          size="sm"
          @update:model-value="write({ offset: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="control.fallback"
          :range="valueRange"
          label="断线回退"
          size="sm"
          @update:model-value="write({ fallback: $event ?? defaultNum })"
        />
      </div>
    </template>
  </div>
</template>

<style scoped lang="scss">
.effect-var-row {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);

  &__head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
  }

  &__map {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 6px;
  }
}
</style>
