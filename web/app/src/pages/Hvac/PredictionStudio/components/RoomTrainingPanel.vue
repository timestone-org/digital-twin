<script setup lang="ts">
/** @fileoverview 房间当前预测配置与工作流评估。 */
import { computed, ref, watch } from 'vue'
import { PERMISSION_CODES, type AcModel } from '@dt/contracts'
import { DtButton, DtEmpty, DtNotice, DtSelect, DtTag } from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'
import {
  isModelBusy,
  MODEL_STATUS_VIEW,
  predictionModeLabel,
} from '@/features/hvac/modelView'
import WorkflowEvaluation from '@/features/hvac/WorkflowEvaluation.vue'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{
  models: readonly AcModel[]
  initialModel?: string
}>()
const emit = defineEmits<{
  'go-workflows': []
}>()
const auth = useAuthStore()
const selectedId = ref('')
const hasWorkflowBinding = ref<boolean | null>(null)
watch(
  () => props.initialModel,
  (id) => {
    selectedId.value = id ?? ''
  },
  { immediate: true },
)
const selected = computed(
  () =>
    props.models.find((item) => item.id === selectedId.value) ??
    props.models[0],
)
watch(
  () => selected.value?.id,
  () => {
    hasWorkflowBinding.value = null
  },
)
const statusBadge = computed(() => {
  const current = selected.value
  if (!current) return null
  if (current.status === 'ready' && hasWorkflowBinding.value === false) {
    return { label: '待绑定', intent: 'neutral' as const }
  }
  return MODEL_STATUS_VIEW[current.status]
})
const canJumpWorkflows = computed(
  () =>
    hasWorkflowBinding.value === false &&
    auth.can([PERMISSION_CODES.modelingView]),
)
const options = computed(() =>
  props.models.map((item) => ({
    value: item.id,
    label: item.name + ' · ' + predictionModeLabel(item.prediction_mode),
  })),
)
</script>
<template>
  <section
    aria-label="房间训练评估"
    class="flex min-w-0 max-w-[100rem] flex-col gap-4"
  >
    <template v-if="selected">
      <header class="flex flex-wrap items-center justify-between gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="m-0 text-base font-semibold">{{ selected.name }}</h2>
          <DtTag
            v-if="statusBadge"
            size="sm"
            :intent="statusBadge.intent"
            data-test="training-status-tag"
          >
            {{ statusBadge.label }}
          </DtTag>
        </div>
        <div class="flex flex-wrap items-center gap-4">
          <DtSelect
            v-if="models.length > 1"
            label="预测配置"
            :model-value="selected.id"
            :options="options"
            @update:model-value="selectedId = $event"
          />
          <DtButton
            v-if="canJumpWorkflows"
            size="sm"
            variant="outline"
            intent="primary"
            data-test="go-bind-workflow"
            @click="emit('go-workflows')"
          >
            前往绑定工作流
          </DtButton>
          <RouterLink
            class="text-sm text-accent-on-surface underline"
            :to="{
              path: '/hvac/models/' + selected.id,
              query: { from: 'studio', tab: 'metrics' },
            }"
            >配置详情</RouterLink
          >
        </div>
      </header>
      <DtNotice v-if="selected.status === 'failed'" intent="danger">
        {{ selected.error || '训练失败，请在配置详情中查看原因。' }}
      </DtNotice>
      <DtNotice v-if="isModelBusy(selected)" intent="info">
        训练进行中，当前展示已绑定版本的结果。
      </DtNotice>
      <PageWarning
        v-if="selected.is_batch_stale || selected.is_feature_stale"
        title="训练数据已变更"
        message="训练后数据批次或特征口径已更新。"
      />
      <WorkflowEvaluation
        :key="selected.id"
        :model="selected"
        @evaluated="hasWorkflowBinding = $event"
      />
    </template>
    <DtEmpty
      v-else
      title="该房间尚无预测配置"
      hint="创建预测配置并完成训练后，可在这里查看误差、评估样本和工作流版本。"
    />
  </section>
</template>
