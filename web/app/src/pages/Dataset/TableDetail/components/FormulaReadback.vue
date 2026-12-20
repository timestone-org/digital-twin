<script setup lang="ts">
/** @fileoverview 公式校验结果展示条，呈现状态标签、错误提示、异常信息或表达式读法。 */
import { DtIcon, DtSpinner, DtTag } from '@dt/ui'

import FormulaNotation from './FormulaNotation.vue'
import type { FormulaCheckStatus } from '../scripts/useFormulaValidation'

const props = defineProps<{
  source?: string | undefined
  status: FormulaCheckStatus
  error: string
  failure: string
  notation: unknown
  readback: string
  isFresh: boolean
}>()
</script>

<template>
  <div class="flex min-w-0 items-start gap-2 text-2xs">
    <DtSpinner v-if="props.status === 'checking'" :size="12" class="mt-0.5" />
    <DtTag v-else-if="props.status === 'invalid'" intent="danger">有误</DtTag>
    <DtTag v-else-if="props.status === 'ok' && props.isFresh" intent="success">
      可用
    </DtTag>

    <p v-if="props.error" class="flex items-start gap-1.5 text-state-danger">
      <DtIcon name="alert-circle" :size="14" class="mt-0.5 shrink-0" />
      <span>{{ props.error }}</span>
    </p>
    <p
      v-else-if="props.failure"
      class="flex items-start gap-1.5 text-state-warning"
    >
      <DtIcon name="alert-triangle" :size="14" class="mt-0.5 shrink-0" />
      <span>
        无法连接校验服务（{{ props.failure }}）。保存时将由服务端校验公式。
      </span>
    </p>
    <div v-else-if="props.isFresh && props.notation" class="fe-math">
      <FormulaNotation
        :node="props.notation"
        :source="props.source ?? props.readback"
      />
    </div>
    <p v-else-if="props.isFresh && props.readback" class="text-text-disabled">
      读作：{{ props.readback }}
    </p>
  </div>
</template>

<style scoped lang="scss">
.fe-math {
  flex: 1;
  min-width: 0;
}
</style>
