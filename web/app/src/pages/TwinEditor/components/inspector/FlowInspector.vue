<script setup lang="ts">
/** @fileoverview 能量流检查器，用于配置名称、能源种类、线宽、反向流动、路径锚点与显隐规则。 */
import {
  FLOW_KIND_OPTIONS,
  type TwinAnchor,
  type TwinFlowLink,
} from '@dt/twin-config'
import { DtField, DtInput, DtSelect, DtSlider, DtSwitch } from '@dt/ui'
import { computed } from 'vue'

import AnchorPathField from '../fields/AnchorPathField.vue'
import InspectorSection from '../fields/InspectorSection.vue'
import VisibilityFields from '../fields/VisibilityFields.vue'

const props = defineProps<{
  modelValue: TwinFlowLink
  anchors: readonly TwinAnchor[]
}>()

const emit = defineEmits<{ 'update:modelValue': [TwinFlowLink] }>()

// 能源种类下拉选项
const KIND_OPTIONS = [
  { value: '', label: '（不指定，用缺省色）' },
  ...FLOW_KIND_OPTIONS.map((option) => ({
    value: option.kind,
    label: option.label,
  })),
]

const WIDTH_RANGE = { min: 0.1, max: 20, step: 0.1 } // 线宽倍率范围

const kindOptions = computed(() => {
  const current = props.modelValue.kind
  const known = KIND_OPTIONS.some((option) => option.value === current)
  return known
    ? [...KIND_OPTIONS]
    : [...KIND_OPTIONS, { value: current, label: `自定义：${current}` }]
})

/**
 * 更新能量流配置字段。
 * @param patch 待更新的能量流字段
 */
function write(patch: Partial<TwinFlowLink>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}
</script>

<template>
  <div class="flex flex-col">
    <InspectorSection title="基本">
      <DtField label="名称" size="sm">
        <DtInput
          :model-value="modelValue.name"
          aria-label="名称"
          size="sm"
          @update:model-value="write({ name: $event })"
        />
      </DtField>

      <DtField
        label="能源种类"
        hint="仅影响配色，留空时使用默认颜色。"
        size="sm"
      >
        <DtSelect
          :model-value="modelValue.kind"
          :options="kindOptions"
          aria-label="能源种类"
          size="sm"
          @update:model-value="write({ kind: $event })"
        />
      </DtField>

      <DtField label="线宽倍率" hint="也影响粒子大小" size="sm">
        <DtSlider
          :model-value="modelValue.width"
          :range="WIDTH_RANGE"
          show-value
          @update:model-value="write({ width: $event })"
        />
      </DtField>

      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-text-secondary">允许负强度反向流动</span>
        <DtSwitch
          :model-value="modelValue.reversible"
          aria-label="允许负强度反向流动"
          size="sm"
          @update:model-value="write({ reversible: $event })"
        />
      </div>
    </InspectorSection>

    <InspectorSection title="路径锚点">
      <AnchorPathField
        :model-value="modelValue.pathAnchors"
        :anchors="anchors"
        @update:model-value="write({ pathAnchors: $event })"
      />
    </InspectorSection>

    <InspectorSection title="显隐">
      <VisibilityFields
        :model-value="modelValue.visibility"
        @update:model-value="write({ visibility: $event })"
      />
    </InspectorSection>
  </div>
</template>
