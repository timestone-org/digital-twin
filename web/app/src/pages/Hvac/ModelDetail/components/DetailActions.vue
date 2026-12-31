<script setup lang="ts">
/** @fileoverview 模型详情页头部操作栏，提供实时推荐、重训与删除入口。 */
import type { AcModel } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtTooltip, DtIconButton } from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import { hasStartup, isModelBusy } from '@/features/hvac/modelView'

const props = withDefaults(
  defineProps<{
    model: AcModel | null
    workflowTraining?: boolean
    retraining?: boolean
    deleting?: boolean
  }>(),
  {
    workflowTraining: false,
    retraining: false,
    deleting: false,
  },
)

const emit = defineEmits<{ liveTest: []; retrain: []; remove: [] }>()
</script>

<template>
  <div class="flex items-center gap-2">
    <DtTooltip
      v-if="props.model && hasStartup(props.model.prediction_mode)"
      :content="
        props.model !== null && props.model.trained_at === null
          ? '尚无成功的训练记录，请先完成训练。'
          : ''
      "
    >
      <DtButton
        intent="primary"
        size="sm"
        icon="activity"
        :disabled="
          props.model === null ||
          props.model.trained_at === null ||
          props.deleting
        "
        @click="emit('liveTest')"
      >
        开机组合推荐
      </DtButton>
    </DtTooltip>
    <PermGuard :codes="[PERMISSION_CODES.acManage]">
      <DtButton
        v-if="!props.workflowTraining && props.model"
        variant="outline"
        intent="neutral"
        size="sm"
        :loading="props.retraining"
        :disabled="
          props.model === null || isModelBusy(props.model) || props.deleting
        "
        @click="emit('retrain')"
      >
        重训
      </DtButton>
      <DtIconButton
        intent="danger"
        variant="ghost"
        size="sm"
        icon="trash"
        label="删除"
        :loading="props.deleting"
        :disabled="props.model === null || props.retraining"
        @click="emit('remove')"
      />
    </PermGuard>
  </div>
</template>
