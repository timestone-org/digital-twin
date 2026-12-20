<script setup lang="ts">
/** @fileoverview 房间工作流的绑定范围、版本评估和训练记录入口。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  PERMISSION_CODES,
  type AcModel,
  type AcWorkflowBinding,
} from '@dt/contracts'
import { DtButton, DtNotice, DtSelect } from '@dt/ui'
import { listAcWorkflowBindings } from '@/api/hvac'
import {
  readWorkflowEvaluation,
  type WorkflowEvaluation,
} from './workflowEvaluation'
import WorkflowScores from './WorkflowScores.vue'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { hasStartup, hasShutdown } from '@/features/hvac/modelView'
import { useAuthStore } from '@/stores/auth'

const props = defineProps<{ model: AcModel; detail?: boolean }>()
const emit = defineEmits<{ evaluated: [hasWorkflow: boolean] }>()
const auth = useAuthStore()
const mayRead = computed(() => auth.can([PERMISSION_CODES.modelingView]))
const read = useRacedFetch()
const bindings = ref<AcWorkflowBinding[]>([])
const loading = ref(false)
const error = ref('')
const selectedId = ref('')
const result = ref<WorkflowEvaluation | null>(null)
const versionRead = useRacedFetch()
const versionPending = ref(false)
const versionError = ref('')
const kinds = {
  hvac_startup: '开机达标时间',
  hvac_shutdown_loss: '关机失标时间',
  hvac_shutdown: '停机保持达标时间',
} satisfies Record<AcWorkflowBinding['kind'], string>
const options = computed(() =>
  bindings.value
    .filter((item) =>
      item.kind === 'hvac_startup'
        ? hasStartup(props.model.prediction_mode)
        : hasShutdown(props.model.prediction_mode),
    )
    .map((item) => {
      const scope = item.running_set?.join(' + ') || item.serial || '整个房间'
      return {
        value: JSON.stringify([item.kind, scope, item.model_version_id]),
        label: kinds[item.kind] + ' · ' + scope,
        item,
      }
    }),
)
const selected = computed(
  () =>
    options.value.find((option) => option.value === selectedId.value) ??
    options.value[0],
)
/** 读取当前模型的工作流绑定列表。 */
async function loadBindings(): Promise<void> {
  bindings.value = []
  loading.value = true
  error.value = ''
  await read.run((signal) => listAcWorkflowBindings(props.model.id, signal), {
    ok: (items) => {
      bindings.value = items
      emit('evaluated', items.length > 0)
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

/** 读取当前选中工作流版本的评估结果。 */
async function loadVersion(): Promise<void> {
  versionRead.cancel()
  result.value = null
  versionError.value = ''
  versionPending.value = false
  const id = selected.value?.item.model_version_id
  if (!id || !mayRead.value) return
  versionPending.value = true
  await versionRead.run((signal) => readWorkflowEvaluation(id, signal), {
    ok: (item) => {
      result.value = item
    },
    fail: (caught) => {
      versionError.value = describeError(caught)
    },
    settled: () => {
      versionPending.value = false
    },
  })
}

watch(
  () => [props.model.id, props.model.updated_at, props.model.workflow_run_id],
  loadBindings,
  { immediate: true },
)
watch([() => selected.value?.item.model_version_id, mayRead], loadVersion, {
  immediate: true,
})
onBeforeUnmount(() => {
  read.cancel()
  versionRead.cancel()
})
</script>
<template>
  <section class="flex flex-col gap-3" aria-label="绑定工作流评估">
    <h2 v-if="detail" class="m-0 text-base font-semibold">工作流训练结果</h2>
    <template v-if="error">
      <DtNotice intent="danger">{{ error }}</DtNotice>
      <DtButton
        size="sm"
        variant="outline"
        class="self-start"
        @click="loadBindings"
      >
        重新读取绑定
      </DtButton>
    </template>
    <p v-else-if="loading" role="status" class="text-sm text-text-secondary">
      正在读取已绑定的工作流…
    </p>
    <div
      v-else-if="selected"
      class="flex min-w-0 flex-col gap-4 rounded-lg border border-border-subtle bg-surface-raised p-5"
    >
      <DtSelect
        v-if="options.length !== 1"
        label="工作流用途与范围"
        :options="options"
        :model-value="selected.value"
        @update:model-value="selectedId = $event"
      />
      <strong v-else class="text-sm">{{ selected.label }}</strong>
      <DtNotice
        v-if="selected.item.assessment?.is_eligible === false"
        intent="warning"
      >
        此绑定当前不可用于预测。{{ selected.item.assessment.reason }}
      </DtNotice>
      <p v-if="!mayRead" class="text-sm text-text-secondary">
        查看版本指标需要分析建模查看权限。
      </p>
      <p
        v-else-if="versionPending"
        role="status"
        class="text-sm text-text-secondary"
      >
        正在读取版本评估…
      </p>
      <template v-else-if="versionError">
        <DtNotice intent="danger">{{ versionError }}</DtNotice>
        <DtButton
          size="sm"
          variant="outline"
          class="self-start"
          @click="loadVersion"
        >
          重新读取评估
        </DtButton>
      </template>
      <WorkflowScores
        v-else-if="result"
        :result="result"
        :startup="selected.item.kind === 'hvac_startup'"
        :detail="detail ?? false"
      />
    </div>
    <p
      v-else
      class="rounded border border-border-subtle p-3 text-sm text-text-secondary"
    >
      尚未绑定工作流版本。完成训练并绑定版本后，可按预测用途和机组组合核对评估。
    </p>
  </section>
</template>
