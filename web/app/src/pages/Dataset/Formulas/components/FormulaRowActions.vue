<script setup lang="ts">
/** @fileoverview 单条公式行的操作按钮组，供表格与卡片视图共用。 */
import type { DatasetFormulaDef } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'

const props = defineProps<{ formula: DatasetFormulaDef }>()

const emit = defineEmits<{
  usages: [formula: DatasetFormulaDef]
  edit: [formula: DatasetFormulaDef]
  toggle: [formula: DatasetFormulaDef]
  restore: [formula: DatasetFormulaDef]
  remove: [formula: DatasetFormulaDef]
}>()

defineOptions({ inheritAttrs: false })
</script>

<template>
  <div v-bind="$attrs" class="flex items-center justify-end gap-1">
    <DtIconButton
      intent="primary"
      icon="link"
      label="查看引用"
      tooltip="查看引用此公式的台账列"
      @click="emit('usages', props.formula)"
    />
    <PermGuard :codes="[PERMISSION_CODES.formulaManage]">
      <DtIconButton
        intent="primary"
        icon="pencil"
        label="编辑公式"
        @click="emit('edit', props.formula)"
      />
      <DtIconButton
        intent="primary"
        :icon="props.formula.is_enabled ? 'toggle-left' : 'toggle-right'"
        :label="props.formula.is_enabled ? '停用公式' : '启用公式'"
        @click="emit('toggle', props.formula)"
      />
      <DtIconButton
        v-if="props.formula.is_builtin"
        intent="primary"
        icon="refresh-cw"
        label="恢复出厂口径"
        tooltip="恢复出厂口径（保留启用状态）"
        @click="emit('restore', props.formula)"
      />
      <DtIconButton
        v-else
        intent="danger"
        icon="trash"
        label="删除公式"
        @click="emit('remove', props.formula)"
      />
    </PermGuard>
  </div>
</template>
