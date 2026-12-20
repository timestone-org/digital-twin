<script setup lang="ts">
/** @fileoverview 锚点检查器，用于配置名称、位置、读数格式、交互与显隐规则。 */
import type { TwinAnchor, TwinVisibilityRule } from '@dt/twin-config'
import { DtButton, DtInput, DtNumberInput, DtSelect, DtSwitch } from '@dt/ui'

import InspectorSection from '../fields/InspectorSection.vue'
import type { TwinFrameView } from '../../scripts/coordFrame'
import PositionField from '../fields/PositionField.vue'
import VisibilityFields from '../fields/VisibilityFields.vue'

const props = defineProps<{
  parts?: readonly { id: string; name: string }[]
  modelValue: TwinAnchor
  /** 当前坐标基准视图。 */
  frame: TwinFrameView
  /** 是否处于视口位置拾取模式。 */
  picking: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinAnchor]
  requestPickPosition: []
  cancelPick: []
}>()

// 小数位允许范围
const DECIMALS_RANGE = { min: 0, max: 10, step: 1 } as const

/**
 * 更新锚点配置字段。
 * @param patch 待更新的锚点字段
 */
function write(patch: Partial<TwinAnchor>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新锚点显隐规则。
 * @param visibility 新的显隐规则
 */
function writeVisibility(visibility: TwinVisibilityRule): void {
  write({ visibility })
}

/**
 * 切换是否固定小数位数。
 * @param fixed 是否固定小数位数
 */
function toggleDecimals(fixed: boolean): void {
  write({ decimals: fixed ? 1 : null })
}

/**
 * 更新固定小数位数。
 * @param next 新的小数位数
 */
function writeDecimals(next: number | undefined): void {
  write({ decimals: next ?? 0 })
}

/** 切换视口位置拾取状态。 */
function togglePick(): void {
  if (props.picking) emit('cancelPick')
  else emit('requestPickPosition')
}
</script>

<template>
  <div class="flex flex-col">
    <InspectorSection title="锚点">
      <DtInput
        :model-value="modelValue.name"
        label="锚点名称"
        size="sm"
        @update:model-value="write({ name: $event })"
      />
    </InspectorSection>

    <InspectorSection title="位置">
      <div class="flex flex-col gap-1.5">
        <span class="text-xs text-text-secondary">坐标</span>
        <PositionField
          :model-value="modelValue.position"
          :frame="frame"
          @update:model-value="write({ position: $event })"
        />
      </div>
      <DtButton
        :pressed="picking"
        size="sm"
        icon="magnet"
        block
        @click="togglePick"
      >
        {{ picking ? '点模型表面放置…（取消）' : '从视口拾取位置' }}
      </DtButton>
    </InspectorSection>

    <InspectorSection title="读数">
      <DtInput
        :model-value="modelValue.label"
        label="前缀"
        hint="留空时仅显示数值"
        size="sm"
        @update:model-value="write({ label: $event })"
      />
      <DtInput
        :model-value="modelValue.unit"
        label="单位"
        size="sm"
        @update:model-value="write({ unit: $event })"
      />
      <DtSwitch
        :model-value="modelValue.decimals !== null"
        label="固定小数位"
        size="sm"
        @update:model-value="toggleDecimals"
      />
      <DtNumberInput
        v-if="modelValue.decimals !== null"
        :model-value="modelValue.decimals"
        :range="DECIMALS_RANGE"
        label="小数位"
        size="sm"
        @update:model-value="writeDecimals"
      />
      <p v-else class="text-xs text-text-disabled">
        保留原始小数位，不补零、不截断。
      </p>
    </InspectorSection>

    <InspectorSection title="读数交互">
      <DtSelect
        label="点击打开部件详情"
        size="sm"
        :model-value="modelValue.detailPartId ?? ''"
        :options="[
          { value: '', label: '只显示读数' },
          ...(parts ?? []).map((p) => ({ value: p.id, label: p.name || p.id })),
        ]"
        @update:model-value="write({ detailPartId: String($event) })"
      />
      <DtInput
        label="突出显示的状态值"
        size="sm"
        placeholder="例如：故障"
        :model-value="modelValue.alertValue ?? ''"
        @update:model-value="write({ alertValue: $event })"
      />
    </InspectorSection>
    <InspectorSection title="显隐">
      <VisibilityFields
        :model-value="modelValue.visibility"
        @update:model-value="writeVisibility"
      />
    </InspectorSection>
  </div>
</template>
