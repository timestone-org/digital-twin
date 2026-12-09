<script setup lang="ts">
/** @fileoverview 房间工作流的绑定范围、版本评估和训练记录入口。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import {
  PERMISSION_CODES,
  type AcModel,
  type AcWorkflowBinding,
  type ModelingVersion,
} from '@dt/contracts'
import { DtButton, DtNotice, DtSelect } from '@dt/ui'
import { listAcWorkflowBindings } from '@/api/hvac'
import { getModelingVersion } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  formatMinutes,
  formatMse,
  formatR2,
  hasStartup,
  hasShutdown,
} from '@/features/hvac/modelView'
import { useAuthStore } from '@/stores/auth'
import { formatMinuteStamp } from '@/utils/datetime'

const props = defineProps<{ model: AcModel }>()
const auth = useAuthStore()
const mayRead = computed(() => auth.can([PERMISSION_CODES.modelingView]))
const read = useRacedFetch()
const bindings = ref<AcWorkflowBinding[]>([])
const loading = ref(false)
const error = ref('')
const selectedId = ref('')
const version = ref<ModelingVersion | null>(null)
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
const stats = computed(() => {
  const metrics = version.value?.metrics
  const rmse = metrics?.['rmse']
  return [
    { label: '决定系数 R²', text: formatR2(metrics?.['r2']) },
    {
      label: '均方误差 MSE',
      text: formatMse(metrics?.['mse'] ?? (rmse == null ? null : rmse ** 2)),
    },
    { label: '平均绝对误差 MAE', text: formatMinutes(metrics?.['mae']) },
  ]
})

async function loadBindings(): Promise<void> {
  loading.value = true
  error.value = ''
  await read.run((signal) => listAcWorkflowBindings(props.model.id, signal), {
    ok: (items) => {
      bindings.value = items
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

async function loadVersion(): Promise<void> {
  versionRead.cancel()
  version.value = null
  versionError.value = ''
  versionPending.value = false
  const id = selected.value?.item.model_version_id
  if (!id || !mayRead.value) return
  versionPending.value = true
  await versionRead.run((signal) => getModelingVersion(id, signal), {
    ok: (item) => {
      version.value = item
    },
    fail: (caught) => {
      versionError.value = describeError(caught)
    },
    settled: () => {
      versionPending.value = false
    },
  })
}

watch(() => props.model.updated_at, loadBindings, { immediate: true })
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
    <h3 class="m-0 text-base font-semibold">工作流版本评估</h3>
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
      class="flex flex-col gap-4 rounded-lg border border-border-subtle bg-surface-raised p-4"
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
      <template v-else-if="version">
        <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span>{{ version.name }} · v{{ version.version }}</span>
          <time :datetime="version.created_at">{{
            formatMinuteStamp(version.created_at)
          }}</time>
          <RouterLink
            class="text-accent-on-surface underline"
            :to="{
              path: '/modeling/pipelines/' + version.pipeline_id,
              query: { run_id: version.run_id },
            }"
          >
            查看本次训练记录
          </RouterLink>
        </div>
        <dl
          class="m-0 grid grid-cols-3 gap-2 border-y border-border-subtle py-3 tabular-nums"
        >
          <template v-for="stat in stats" :key="stat.label">
            <dt class="row-start-1 text-xs text-text-secondary">
              {{ stat.label }}
            </dt>
            <dd class="row-start-2 m-0 mt-1 text-lg font-semibold">
              {{ stat.text }}
            </dd>
          </template>
        </dl>
        <p class="text-xs text-text-secondary">
          指标取自该版本训练时保存的评估。可在训练记录中核对样本划分和逐步结果。
        </p>
      </template>
    </div>
    <p
      v-else
      class="rounded border border-border-subtle p-3 text-sm text-text-secondary"
    >
      尚未绑定工作流版本。完成训练并绑定版本后，可按预测用途和机组组合核对评估。
    </p>
  </section>
</template>
