<script setup lang="ts">
/** @fileoverview 单个绑定槽编辑行，支持选择数据来源、配置来源参数与解除绑定。 */
import type {
  BindingPayload,
  BindingSourceKind,
  DtSelectOption,
} from '@dt/contracts'
import { BINDING_SOURCE_KINDS } from '@dt/contracts'
import { DtButton, DtHelpTip, DtSelect } from '@dt/ui'

import type { BindingSlotRow } from '@/features/dashboard/bindingSlots'
import BindingSourceEditor from './BindingSourceEditor.vue'

const props = defineProps<{
  row: BindingSlotRow
  binding: BindingPayload | null
  /** 同节点内其它槽的 fieldKey，供派生绑定选择输入。 */
  siblingKeys: readonly string[]
}>()

const emit = defineEmits<{
  write: [binding: BindingPayload]
  drop: [fieldKey: string]
  bind: [fieldKey: string]
  pick: [fieldKey: string]
}>()

// 数据来源显示名称映射
const SOURCE_LABELS: Record<BindingSourceKind, string> = {
  opcua: '实时点位',
  static: '常量',
  computed: '派生',
  archive: '点位历史',
  dataset: '数据台账',
}

// 数据来源下拉选项
const SOURCE_OPTIONS: readonly DtSelectOption[] = BINDING_SOURCE_KINDS.map(
  (kind) => ({ value: kind, label: SOURCE_LABELS[kind] }),
)

/**
 * 切换绑定数据来源并清空上一来源的配置值。
 * @param raw 目标数据来源标识
 */
function changeKind(raw: string): void {
  const current = props.binding
  const kind = BINDING_SOURCE_KINDS.find((item) => item === raw)
  if (current === null || kind === undefined) return
  emit('write', {
    ...current,
    sourceKind: kind,
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
  })
}
</script>

<template>
  <fieldset class="m-0 min-w-0 border-0 p-0">
    <legend class="mb-1.5 max-w-full text-xs text-text-secondary">
      {{ row.spec.label }}
      <DtHelpTip
        :text="`字段键：${row.fieldKey}`"
        :label="`${row.spec.label}说明`"
      />
    </legend>
    <div class="flex flex-col gap-2">
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <template v-if="binding">
          <DtSelect
            class="w-28 min-w-0 max-w-full"
            :model-value="binding.sourceKind"
            :options="SOURCE_OPTIONS"
            size="sm"
            aria-label="数据来源"
            @update:model-value="changeKind"
          />
          <DtButton
            class="ml-auto"
            size="sm"
            variant="ghost"
            intent="danger"
            icon="trash"
            aria-label="解除绑定"
            @click="emit('drop', row.fieldKey)"
          />
        </template>
        <DtButton
          v-else
          size="sm"
          variant="outline"
          icon="plus"
          @click="emit('bind', row.fieldKey)"
        >
          绑定
        </DtButton>
      </div>
      <BindingSourceEditor
        v-if="binding"
        :spec="row.spec"
        :binding="binding"
        :sibling-keys="siblingKeys"
        @write="emit('write', $event)"
        @pick="emit('pick', row.fieldKey)"
      />
    </div>
  </fieldset>
</template>
