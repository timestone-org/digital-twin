<script setup lang="ts">
/** @fileoverview 公式计算来源配置区块，挂载公式编辑器并展示校验错误。 */
import { DtNotice } from '@dt/ui'

import FormulaEditor from './FormulaEditor.vue'

const props = defineProps<{
  formulaError: string
  tableId: string
  columnKey: string
  unit: string
}>()

const emit = defineEmits<{ validity: [ok: boolean] }>()

const formula = defineModel<string>('formula', { required: true })
</script>

<template>
  <div class="flex flex-col gap-3">
    <FormulaEditor
      v-model:formula="formula"
      :table-id="props.tableId"
      :column-key="props.columnKey"
      :unit="props.unit"
      @validity="emit('validity', $event)"
    />
    <DtNotice v-if="props.formulaError" intent="danger">
      {{ props.formulaError }}
    </DtNotice>
  </div>
</template>
