<script setup lang="ts">
/**
 * @fileoverview 单个模型特效变量的联动控制卡：自动 / 固定值 / 点位绑定与线性映射。
 */
import type { BindingPayload, ModelEffectVariable } from '@dt/contracts'
import {
  TWIN_MODEL_EFFECT_VAR_MODES,
  modelEffectRowFieldKey,
  parseEffectScalar,
  resolveModelEffectScalar,
  type TwinModelEffectVarControl,
} from '@dt/twin-config'
import {
  DtButton,
  DtNotice,
  DtNumberInput,
  DtSelect,
  DtSwitch,
  DtTag,
} from '@dt/ui'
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
  { value: 'default', label: '自动（有绑定走点位，否则默认）' },
  { value: 'static', label: '固定数值' },
  { value: 'point', label: '点位联动（可调比例/回退）' },
]

/**
 * 将静态绑定值格式化为可读文本。
 * @param raw 原始静态绑定值
 */
function formatStaticBinding(raw: unknown): string {
  if (raw === null || raw === undefined) return ''
  if (
    typeof raw === 'string' ||
    typeof raw === 'number' ||
    typeof raw === 'boolean'
  ) {
    return String(raw)
  }
  return JSON.stringify(raw)
}

const fieldKey = computed(() => modelEffectRowFieldKey(props.rowIndex))
const bound = computed(() =>
  props.bindings.find((item) => item.fieldKey === fieldKey.value),
)
const boundSummary = computed(() => {
  const item = bound.value
  if (item === undefined) return '尚未绑定点位'
  if (item.sourceKind === 'opcua') return item.nodeKey || '已绑定点位'
  if (item.sourceKind === 'static') {
    return `固定值：${formatStaticBinding(item.staticValueJson)}`
  }
  if (item.sourceKind === 'computed') return '派生计算公式'
  if (item.sourceKind === 'dataset') return '数据台账字段'
  const detail = item.detailJson
  return detail !== null && 'nodeKey' in detail && detail.nodeKey !== ''
    ? `历史点位：${detail.nodeKey}`
    : '历史点位序列'
})
const label = computed(
  () => props.spec?.label || props.control.label || props.control.key,
)
const unit = computed(() => props.spec?.unit || props.control.unit || '')
const rangeMin = computed<number | null>(
  () => props.spec?.min ?? props.control.min,
)
const rangeMax = computed<number | null>(
  () => props.spec?.max ?? props.control.max,
)
const defaultNum = computed(() =>
  props.spec === undefined ? 0 : defaultScalarOf(props.spec),
)
const liveParsed = computed(() => parseEffectScalar(props.liveValue))
const effectiveValue = computed(() => {
  if (props.simulatedValue !== undefined) return props.simulatedValue
  return resolveModelEffectScalar(
    props.control,
    props.liveValue,
    defaultNum.value,
  )
})
const statusBadge = computed<{
  label: string
  intent: 'success' | 'warning' | 'neutral'
}>(() => {
  if (props.simulatedValue !== undefined)
    return { label: '模拟中', intent: 'warning' }
  if (props.control.mode === 'static')
    return { label: '固定值', intent: 'neutral' }
  if (liveParsed.value !== null) return { label: '实时', intent: 'success' }
  if (bound.value !== undefined) return { label: '断线回退', intent: 'warning' }
  return { label: '默认', intent: 'neutral' }
})
const valueRange = computed(() => ({
  min: rangeMin.value ?? -1e6,
  max: rangeMax.value ?? 1e6,
  step: props.spec?.step ?? 1,
}))
const enumOptions = computed(() =>
  (props.spec?.options ?? []).map((opt) => ({
    value: String(opt.value),
    label: opt.label,
  })),
)

/**
 * 更新当前变量的控制配置。
 * @param patch 需要合并的配置字段
 */
function write(patch: Partial<TwinModelEffectVarControl>): void {
  emit('update', { ...props.control, ...patch })
}

/**
 * 切换变量的控制模式。
 * @param raw 选中的控制模式标识
 */
function writeMode(raw: string): void {
  const mode = TWIN_MODEL_EFFECT_VAR_MODES.find((item) => item === raw)
  if (mode !== undefined) write({ mode })
}

/**
 * 更新枚举类型变量的固定取值。
 * @param raw 选中的选项值文本
 */
function writeEnumStatic(raw: string): void {
  const num = Number(raw)
  write({ staticValue: Number.isFinite(num) ? num : defaultNum.value })
}
</script>

<template>
  <div class="effect-var-row">
    <div class="effect-var-row__head">
      <div class="min-w-0 flex-1">
        <span class="text-xs font-medium text-text-primary">{{ label }}</span>
        <span
          v-if="rangeMin !== null && rangeMax !== null"
          class="ml-1.5 text-[11px] text-text-disabled"
        >
          {{ rangeMin }}–{{ rangeMax }}{{ unit }}
        </span>
      </div>
      <div class="flex shrink-0 items-center gap-1">
        <DtTag size="sm" :intent="statusBadge.intent">
          {{ statusBadge.label }}
        </DtTag>
        <DtTag size="sm" mono>
          {{ Number(effectiveValue.toFixed(2)) }}{{ unit ? ` ${unit}` : '' }}
        </DtTag>
      </div>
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

    <template v-if="control.mode === 'static'">
      <DtNotice v-if="bound !== undefined" intent="warning">
        当前处于固定值模式，已绑定的点位（{{ boundSummary }}）已暂停。
        <DtButton
          class="mt-1"
          size="sm"
          variant="soft"
          @click="write({ mode: 'point' })"
        >
          切换为点位联动
        </DtButton>
      </DtNotice>
      <DtSwitch
        v-if="spec?.kind === 'boolean'"
        :model-value="control.staticValue >= 0.5"
        label="固定开关状态"
        size="sm"
        @update:model-value="write({ staticValue: $event ? 1 : 0 })"
      />
      <DtSelect
        v-else-if="spec?.kind === 'enum' && enumOptions.length > 0"
        :model-value="String(control.staticValue)"
        label="固定选项"
        :options="enumOptions"
        size="sm"
        @update:model-value="writeEnumStatic"
      />
      <DtNumberInput
        v-else
        :model-value="control.staticValue"
        :range="valueRange"
        :steppers="false"
        :unit="unit || undefined"
        label="固定数值"
        size="sm"
        @update:model-value="write({ staticValue: $event ?? defaultNum })"
      />
    </template>

    <template v-else-if="control.mode === 'default'">
      <template v-if="bound !== undefined">
        <p class="m-0 break-all text-xs text-text-secondary">
          已绑定：{{ boundSummary }}（实时生效）
        </p>
        <div class="flex flex-wrap gap-1.5">
          <DtButton size="sm" variant="soft" @click="write({ mode: 'point' })">
            调整映射/回退
          </DtButton>
          <DtButton size="sm" variant="ghost" @click="emit('drop', fieldKey)">
            解除绑定
          </DtButton>
        </div>
      </template>
      <div v-else class="flex items-center justify-between gap-2">
        <span class="text-xs text-text-disabled">尚未绑定点位</span>
        <DtButton size="sm" variant="soft" @click="emit('pick', fieldKey)">
          选择点位
        </DtButton>
      </div>
    </template>

    <template v-else-if="control.mode === 'point'">
      <p class="m-0 break-all text-xs text-text-secondary">
        {{ boundSummary }}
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
          :steppers="false"
          label="比例"
          size="sm"
          @update:model-value="write({ scale: $event ?? 1 })"
        />
        <DtNumberInput
          :model-value="control.offset"
          :range="{ min: -1e5, max: 1e5, step: 0.5 }"
          :steppers="false"
          label="偏移"
          size="sm"
          @update:model-value="write({ offset: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="control.fallback"
          :range="valueRange"
          :steppers="false"
          label="断线回退"
          size="sm"
          @update:model-value="write({ fallback: $event ?? defaultNum })"
        />
      </div>
      <p class="m-0 text-[11px] text-text-disabled">
        换算公式：输出 = 原始值 × 比例 + 偏移
      </p>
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
