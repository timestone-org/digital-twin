<script setup lang="ts">
/** @fileoverview 部件检查器，用于配置部件身份、从属关系、关联节点、外观、状态染色效果、显隐、点击与详情卡片。 */
import type {
  TwinCamera,
  TwinClickDistanceRule,
  TwinPart,
  TwinPartClick,
  TwinPanel,
  TwinPartDetail,
  TwinPartEffect,
  TwinPartLook,
  TwinPartTint,
  TwinVisibilityRule,
} from '@dt/twin-config'
import { DtButton, DtField, DtInput } from '@dt/ui'

import InspectorSection from '../fields/InspectorSection.vue'
import NodePicker from '../fields/NodePicker.vue'
import PartClickFields from '../fields/PartClickFields.vue'
import PartParentFields from '../fields/PartParentFields.vue'
import PartDetailFields from '../fields/PartDetailFields.vue'
import PartEffectFields from '../fields/PartEffectFields.vue'
import PartLookFields from '../fields/PartLookFields.vue'
import PartTintFields from '../fields/PartTintFields.vue'
import VisibilityFields from '../fields/VisibilityFields.vue'

const props = defineProps<{
  modelValue: TwinPart
  /** 场景中的信息牌列表。 */
  panels?: readonly TwinPanel[] | undefined
  parts: readonly TwinPart[]
  /** 模型中的全部节点名列表。 */
  nodeNames: readonly string[]
  /** 可选预设视点列表。 */
  cameras: readonly TwinCamera[]
  /** 当前部件之前的详情字段行偏移量。 */
  fieldRowOffset: number
  /** 是否处于视口节点拾取模式。 */
  picking: boolean
  /** 状态染色点位是否已绑定。 */
  tintBound: boolean
  /** 状态效果点位是否已绑定。 */
  effectBound: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinPart]
  requestPickNode: []
  cancelPick: []
  captureView: []
  editDetailView: []
  pickEffectPoint: []
  /** 切换选中指定部件。 */
  selectPart: [partId: string]
}>()

/**
 * 更新部件配置字段。
 * @param patch 待更新的部件字段
 */
function write(patch: Partial<TwinPart>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新部件显隐规则。
 * @param visibility 新的显隐规则
 */
function writeVisibility(visibility: TwinVisibilityRule): void {
  write({ visibility })
}

/**
 * 更新部件外观配置。
 * @param look 新的外观配置
 */
function writeLook(look: TwinPartLook): void {
  write({ look })
}

/**
 * 更新部件状态染色配置。
 * @param tint 新的状态染色配置，null 表示清除
 */
function writeTint(tint: TwinPartTint | null): void {
  write({ tint })
}

/**
 * 更新部件状态效果配置。
 * @param effect 新的状态效果配置，null 表示清除
 */
function writeEffect(effect: TwinPartEffect | null): void {
  write({ effect })
}

/**
 * 更新部件点击动作配置。
 * @param click 新的点击动作配置
 */
function writeClick(click: TwinPartClick): void {
  write({ click })
}

/**
 * 更新部件点击距离规则。
 * @param clickDistance 新的点击距离规则
 */
function writeClickDistance(clickDistance: TwinClickDistanceRule): void {
  write({ clickDistance })
}

/**
 * 更新部件详情卡片配置。
 * @param detail 新的详情卡片配置
 */
function writeDetail(detail: TwinPartDetail): void {
  write({ detail })
}

/** 切换视口节点拾取状态。 */
function togglePick(): void {
  if (props.picking) emit('cancelPick')
  else emit('requestPickNode')
}
</script>

<template>
  <div class="flex flex-col">
    <InspectorSection title="部件">
      <DtInput
        :model-value="modelValue.name"
        label="部件名称"
        size="sm"
        @update:model-value="write({ name: $event })"
      />
      <DtField
        label="部件 ID"
        size="sm"
        help="点击部件时，联动规则会收到该标识，可据此区分事件来源。"
      >
        <code
          class="block truncate rounded bg-surface-sunken px-2 py-1 text-xs text-text-secondary"
          >{{ modelValue.id }}</code
        >
      </DtField>
    </InspectorSection>

    <InspectorSection title="从属">
      <PartParentFields
        :model-value="modelValue"
        :parts="parts"
        @update:model-value="emit('update:modelValue', $event)"
        @select-part="emit('selectPart', $event)"
      />
    </InspectorSection>

    <InspectorSection title="关联节点">
      <NodePicker
        :model-value="modelValue.nodes"
        :candidates="nodeNames"
        placeholder="节点名"
        empty-hint="模型尚未加载，请手动输入 GLB 中的对象名称。"
        @update:model-value="write({ nodes: $event })"
      >
        <template #actions>
          <DtButton
            :pressed="picking"
            size="sm"
            icon="magnet"
            block
            @click="togglePick"
          >
            {{ picking ? '点视口里的模型…（取消）' : '从视口拾取' }}
          </DtButton>
          <p class="text-xs text-text-disabled">
            选中当前部件后，按住 Shift 可在视口连续点选或框选节点。
          </p>
        </template>
      </NodePicker>
    </InspectorSection>

    <InspectorSection title="外观">
      <PartLookFields
        :model-value="modelValue.look"
        @update:model-value="writeLook"
      />
    </InspectorSection>

    <InspectorSection title="状态染色">
      <PartTintFields
        :model-value="modelValue.tint"
        :bound="tintBound"
        @update:model-value="writeTint"
      />
    </InspectorSection>

    <InspectorSection title="状态效果">
      <PartEffectFields
        :model-value="modelValue.effect ?? null"
        :bound="effectBound"
        @update:model-value="writeEffect"
        @pick-point="emit('pickEffectPoint')"
      />
    </InspectorSection>

    <InspectorSection title="显隐">
      <VisibilityFields
        :model-value="modelValue.visibility"
        @update:model-value="writeVisibility"
      />
    </InspectorSection>

    <InspectorSection title="点击">
      <PartClickFields
        :model-value="modelValue.click"
        :distance="modelValue.clickDistance"
        :cameras="cameras"
        @update:model-value="writeClick"
        @update:distance="writeClickDistance"
        @capture-view="emit('captureView')"
      />
    </InspectorSection>

    <InspectorSection title="详情卡片">
      <PartDetailFields
        :panels="panels"
        :part="modelValue"
        :row-offset="fieldRowOffset"
        @update:model-value="writeDetail"
        @edit-view="emit('editDetailView')"
      />
    </InspectorSection>
  </div>
</template>
