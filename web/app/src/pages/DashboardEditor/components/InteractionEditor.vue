<script setup lang="ts">
/**
 * @fileoverview 大屏联动规则编辑面板，支持规则展示与增删改。
 */
import { computed } from 'vue'
import type {
  DashboardNodePayload,
  InteractionEventName,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'
import { reconcileSetActiveGroups } from '@dt/runtime'
import { DtEmpty, DtIconButton } from '@dt/ui'

import { newClientUuid } from '@/api/idempotency'
import InteractionRuleCard from './InteractionRuleCard.vue'
import {
  isInteractiveSource,
  nodeOptionsOf,
  ruleSummary,
  ruleTouchesNode,
  supportedEventsOf,
} from '../scripts/interactionOptions'

const props = defineProps<{
  rules: readonly InteractionRule[]
  nodes: readonly DashboardNodePayload[]
  getManifest: GetModuleManifest
  /** 仅展示与该节点相关的规则；未传时展示全部规则，编辑仍作用于完整列表。 */
  focusNodeId?: string | undefined
}>()

const emit = defineEmits<{ 'update:rules': [rules: InteractionRule[]] }>()

const sourceOptions = computed(() =>
  nodeOptionsOf(
    props.nodes.filter((node) => isInteractiveSource(node, props.getManifest)),
    props.getManifest,
  ),
)

const targetOptions = computed(() =>
  nodeOptionsOf(props.nodes, props.getManifest),
)

const labels = computed(
  () =>
    new Map(targetOptions.value.map((option) => [option.value, option.label])),
)

/**
 * 获取节点显示名称，节点不存在时返回节点标识。
 * @param nodeId 节点标识
 */
function labelOf(nodeId: string): string {
  return labels.value.get(nodeId) ?? nodeId
}

/**
 * 生成联动规则的摘要文案。
 * @param rule 联动规则
 */
function summaryOf(rule: InteractionRule): string {
  return ruleSummary(rule, labelOf)
}

/**
 * 获取规则源节点的模块清单。
 * @param rule 联动规则
 */
function manifestOf(rule: InteractionRule): ModuleManifest | undefined {
  const node = props.nodes.find((item) => item.id === rule.source.nodeId)
  return node === undefined ? undefined : props.getManifest(node.moduleType)
}

/** 获取源控件当前的选项集合。 */
function itemsOfSource(): readonly string[] | null {
  return null
}

/**
 * 提交更新后的联动规则列表。
 * @param next 更新后的规则列表
 */
function commit(next: InteractionRule[]): void {
  emit('update:rules', reconcileSetActiveGroups(next, itemsOfSource))
}

/** 当前视图展示的规则列表。 */
const visibleRules = computed(() => {
  const focus = props.focusNodeId
  if (focus === undefined) return props.rules
  return props.rules.filter((rule) => ruleTouchesNode(rule, focus))
})

/** 新增规则的默认事件源节点标识。 */
const defaultSourceId = computed(() => {
  const focus = props.focusNodeId
  const options = sourceOptions.value
  if (focus !== undefined && options.some((item) => item.value === focus)) {
    return focus
  }
  return options[0]?.value
})

/** 是否存在可作为事件源的节点。 */
const canAdd = computed(() => defaultSourceId.value !== undefined)

/**
 * 获取指定源节点的默认触发事件。
 * @param nodeId 事件源节点标识
 */
function defaultEventOf(nodeId: string): InteractionEventName {
  const node = props.nodes.find((item) => item.id === nodeId)
  const manifest =
    node === undefined ? undefined : props.getManifest(node.moduleType)
  return supportedEventsOf(manifest)[0] ?? 'click'
}

/** 新增一条默认联动规则。 */
function addRule(): void {
  const nodeId = defaultSourceId.value
  if (nodeId === undefined) return
  commit([
    ...props.rules,
    {
      id: newClientUuid(),
      source: { nodeId, event: defaultEventOf(nodeId) },
      action: { type: 'show', targets: [] },
    },
  ])
}

/**
 * 更新指定联动规则。
 * @param next 更新后的规则
 */
function updateRule(next: InteractionRule): void {
  commit(props.rules.map((rule) => (rule.id === next.id ? next : rule)))
}

/**
 * 删除指定联动规则。
 * @param id 规则标识
 */
function removeRule(id: string): void {
  commit(props.rules.filter((rule) => rule.id !== id))
}
</script>

<template>
  <div class="flex flex-col gap-3">
    <DtEmpty
      v-if="canAdd === false && visibleRules.length === 0"
      icon="activity"
      title="没有可交互的模块"
      hint="请先在画布中添加支持交互的模块，再配置联动规则。"
      data-test="ix-empty"
    />
    <template v-else>
      <p
        v-if="visibleRules.length === 0"
        class="m-0 text-2xs text-text-disabled"
        data-test="ix-no-rule"
      >
        {{
          focusNodeId === undefined
            ? '暂无联动规则'
            : '当前模块尚未配置联动规则'
        }}
      </p>
      <InteractionRuleCard
        v-for="rule in visibleRules"
        :key="rule.id"
        :rule="rule"
        :summary="summaryOf(rule)"
        :source-options="sourceOptions"
        :target-options="targetOptions"
        :source-manifest="manifestOf(rule)"
        @update="updateRule"
        @remove="removeRule"
      />
      <DtIconButton
        v-if="canAdd"
        size="sm"
        variant="outline"
        data-test="ix-add"
        intent="primary"
        icon="plus"
        label="新增规则"
        @click="addRule"
      />
    </template>
  </div>
</template>
