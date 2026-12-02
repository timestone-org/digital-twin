<script setup lang="ts">
/**
 * @fileoverview 一条联动规则的编辑卡：头部是摘要与删除，下面是源节点 / 事件 /
 * 动作类型三档下拉，动作自己的字段交给 InteractionActionFields。
 */
import { computed } from 'vue'
import type {
  DtSelectOption,
  InteractionAction,
  InteractionRule,
  ModuleManifest,
} from '@dt/contracts'
import { DtButton, DtSelect } from '@dt/ui'

import InteractionActionFields from './InteractionActionFields.vue'
import {
  ACTION_OPTIONS,
  actionForType,
  eventOptionsFor,
  isActionType,
  isEventName,
} from '../scripts/interactionOptions'

const props = defineProps<{
  rule: InteractionRule
  summary: string
  sourceOptions: readonly DtSelectOption[]
  targetOptions: readonly DtSelectOption[]
  /** 源节点的模块清单，事件选项按它过滤；源节点已删 / 类型未注册时是 undefined。 */
  sourceManifest: ModuleManifest | undefined
}>()

const emit = defineEmits<{
  update: [rule: InteractionRule]
  remove: [id: string]
}>()

const eventOptions = computed(() =>
  eventOptionsFor(props.sourceManifest, props.rule.source.event),
)

function onSource(nodeId: string): void {
  emit('update', { ...props.rule, source: { ...props.rule.source, nodeId } })
}

function onEvent(raw: string): void {
  if (!isEventName(raw)) return
  emit('update', {
    ...props.rule,
    source: { ...props.rule.source, event: raw },
  })
}

function onActionType(raw: string): void {
  if (!isActionType(raw)) return
  const fallback = props.targetOptions[0]?.value ?? ''
  emit('update', {
    ...props.rule,
    action: actionForType(raw, props.rule.action, fallback),
  })
}

function onAction(action: InteractionAction): void {
  emit('update', { ...props.rule, action })
}

function onRemove(): void {
  emit('remove', props.rule.id)
}
</script>

<template>
  <section
    class="flex flex-col gap-2 rounded border border-border-subtle p-2"
    data-test="ix-rule"
  >
    <header class="flex items-center gap-2">
      <span
        class="min-w-0 flex-1 truncate text-xs text-text-primary"
        data-test="ix-summary"
      >
        {{ summary }}
      </span>
      <DtButton
        size="sm"
        variant="ghost"
        intent="danger"
        icon="trash"
        aria-label="删除这条联动"
        data-test="ix-remove"
        @click="onRemove"
      />
    </header>
    <div class="dt-config-grid">
      <DtSelect
        class="dt-config-grid__wide"
        size="sm"
        label="事件源"
        help="选择触发这条规则的模块。可选事件由该模块提供。"
        :model-value="rule.source.nodeId"
        :options="sourceOptions"
        aria-label="事件源"
        @update:model-value="onSource"
      />
      <DtSelect
        size="sm"
        label="触发事件"
        :model-value="rule.source.event"
        :options="eventOptions"
        aria-label="触发事件"
        @update:model-value="onEvent"
      />
      <DtSelect
        size="sm"
        label="动作类型"
        :model-value="rule.action.type"
        :options="ACTION_OPTIONS"
        aria-label="动作类型"
        @update:model-value="onActionType"
      />
    </div>
    <InteractionActionFields
      :action="rule.action"
      :target-options="targetOptions"
      @update="onAction"
    />
  </section>
</template>
