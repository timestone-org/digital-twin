<script setup lang="ts">
/** @fileoverview 将房间、单机或组合预测绑定到已发布的分析模型版本。 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import {
  PERMISSION_CODES,
  type AcModel,
  type AcWorkflowBinding,
  type AcWorkflowCandidate,
} from '@dt/contracts'
import { DtButton, DtPageState, DtSelect } from '@dt/ui'

import {
  listAcWorkflowBindings,
  listAcWorkflowCandidates,
  saveAcWorkflowBindings,
} from '@/api/hvac'
import { hasStartup, hasShutdown } from '@/features/hvac/modelView'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useAuthStore } from '@/stores/auth'

import ServingSetsPanel from './ServingSetsPanel.vue'
import WorkflowCandidateDetails from './WorkflowCandidateDetails.vue'

const props = defineProps<{ modelId: string; model?: AcModel }>()
const emit = defineEmits<{ updated: [model: AcModel] }>()
const auth = useAuthStore()
const read = useRacedFetch()
const mayChoose = computed(() => auth.can([PERMISSION_CODES.modelingView]))
const maySave = computed(() =>
  auth.can([PERMISSION_CODES.acManage, PERMISSION_CODES.modelingPublish]),
)
const bindings = ref<AcWorkflowBinding[]>([])
const options = ref<AcWorkflowCandidate[]>([])
function acceptsKind(kind: AcWorkflowBinding['kind']): boolean {
  const mode = props.model?.prediction_mode
  return kind === 'hvac_startup' ? hasStartup(mode) : hasShutdown(mode)
}
const allowedOptions = computed(() =>
  options.value.filter((option) => acceptsKind(option.kind)),
)
const versionChoices = computed(() =>
  allowedOptions.value.map((option) => ({
    value: option.model_version_id,
    label: `${option.name} · v${option.version} · ${kindLabel(option.kind)} · ${bindingScope(option)}`,
  })),
)
const selected = ref('')
const candidatesById = computed(
  () =>
    new Map(
      allowedOptions.value.map((option) => [option.model_version_id, option]),
    ),
)
const selectedVersion = computed(() => candidatesById.value.get(selected.value))
const boundVersions = computed(() =>
  bindings.value
    .filter((item) => acceptsKind(item.kind))
    .map((item) => ({
      item,
      candidate: candidatesById.value.get(item.model_version_id),
    })),
)
const loading = ref(false)
const saving = ref(false)
const editingSets = ref(false)
const dirty = ref(false)
const error = ref('')
const saved = ref(false)

function kindLabel(kind: AcWorkflowBinding['kind']): string {
  const labels: Record<AcWorkflowBinding['kind'], string> = {
    hvac_startup: '开机达标时间',
    hvac_shutdown: '停机后保持达标时间',
    hvac_shutdown_loss: '关机至首次失标时间',
  }
  return labels[kind]
}

function versionLabel(item: AcWorkflowBinding): string {
  const match = candidatesById.value.get(item.model_version_id)
  return match ? `${match.name} · v${match.version}` : item.model_version_id
}

function bindingScope(item: AcWorkflowBinding): string {
  return item.running_set?.join(' + ') ?? item.serial ?? '整个房间'
}

function startupSource(group: string[]): string {
  const key = JSON.stringify([...group].sort())
  const startup = bindings.value.filter((item) => item.kind === 'hvac_startup')
  const exact = startup.find(
    (item) =>
      JSON.stringify(item.running_set ?? (item.serial ? [item.serial] : [])) ===
      key,
  )
  const fallback = startup.find((item) => !item.serial && !item.running_set)
  const binding = exact ?? fallback
  return binding
    ? `${exact ? '专用工作流' : '房间工作流'} · ${versionLabel(binding)}`
    : '内置预测'
}

async function updated(model: AcModel): Promise<void> {
  emit('updated', model)
  await load()
}

function bindingKey(item: AcWorkflowBinding): string {
  return JSON.stringify([item.kind, item.serial, item.running_set ?? null])
}

function sameScope(left: AcWorkflowBinding, right: AcWorkflowBinding): boolean {
  return bindingKey(left) === bindingKey(right)
}

function setBinding(): void {
  const choice = selectedVersion.value
  if (!choice) return
  const { kind, serial, running_set, model_version_id } = choice
  bindings.value = [
    ...bindings.value.filter((item) => !sameScope(item, choice)),
    {
      kind,
      serial,
      model_version_id,
      ...(running_set ? { running_set } : {}),
    },
  ]
  selected.value = ''
  dirty.value = true
  saved.value = false
}

function remove(item: AcWorkflowBinding): void {
  bindings.value = bindings.value.filter(
    (candidate) => !sameScope(candidate, item),
  )
  dirty.value = true
  saved.value = false
}

async function load(): Promise<void> {
  dirty.value = false
  selected.value = ''
  saved.value = false
  loading.value = true
  error.value = ''
  await read.run(
    (signal) =>
      Promise.all([
        listAcWorkflowBindings(props.modelId, signal),
        mayChoose.value
          ? listAcWorkflowCandidates(props.modelId, signal)
          : Promise.resolve([]),
      ]),
    {
      ok: ([current, available]) => {
        bindings.value = current
        options.value = available
      },
      fail: (caught) => {
        error.value = describeError(caught)
      },
      settled: () => {
        loading.value = false
      },
    },
  )
}

async function save(): Promise<void> {
  if (!maySave.value || !dirty.value || saving.value) return
  saving.value = true
  error.value = ''
  saved.value = false
  try {
    bindings.value = await saveAcWorkflowBindings(props.modelId, {
      bindings: bindings.value,
    })
    dirty.value = false
    saved.value = true
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    saving.value = false
  }
}

onMounted(load)
onBeforeUnmount(read.cancel)
</script>

<template>
  <section
    class="flex max-w-4xl flex-col gap-4 rounded border border-border-subtle p-4"
  >
    <p class="m-0 text-sm text-text-secondary">
      将空调工作流训练并发布后，可分别为服务组合、单台机组和整个房间选择固定版本。
    </p>
    <RouterLink
      v-if="mayChoose"
      to="/modeling/pipelines?folder=hvac"
      class="self-start text-sm text-accent-on-surface"
      >打开空调预测工作流</RouterLink
    >
    <RouterLink
      v-if="mayChoose"
      class="self-start text-sm text-accent-on-surface"
      to="/modeling/models"
    >
      <span>查看分析模型版本</span>
    </RouterLink>

    <DtPageState v-if="loading" :loading="true" :empty="false" />
    <template v-else>
      <p v-if="error" role="alert" class="m-0 text-sm text-danger">
        {{ error }}
        <DtButton v-if="!dirty" size="sm" variant="outline" @click="load">
          重试
        </DtButton>
      </p>
      <p v-if="saved" role="status" class="m-0 text-sm text-text-secondary">
        工作流绑定已保存
      </p>
      <template v-if="model && hasStartup(model.prediction_mode) && !error">
        <h3 class="m-0 text-base font-semibold">服务组合与开机工作流</h3>
        <p class="m-0 text-xs text-text-secondary">
          优先使用组合或单机绑定，其次使用房间绑定。实际生效的模型见本次推荐结果。
        </p>
        <ul class="m-0 grid w-full list-none gap-2 p-0 sm:grid-cols-2">
          <li
            v-for="group in model.serving_sets"
            :key="JSON.stringify(group)"
            class="flex min-w-0 flex-col gap-1 rounded border border-border-subtle p-2"
          >
            <strong class="text-sm">{{ group.join(' + ') }}</strong>
            <span class="break-all text-xs text-text-secondary">{{
              startupSource(group)
            }}</span>
          </li>
        </ul>
        <ServingSetsPanel
          v-if="auth.can([PERMISSION_CODES.acManage]) && !dirty && !saving"
          :model="model"
          @editing="editingSets = $event"
          @saved="updated"
        />
      </template>
      <ul
        v-if="boundVersions.length"
        class="m-0 flex list-none flex-col gap-2 p-0"
      >
        <li
          v-for="{ item, candidate } in boundVersions"
          :key="bindingKey(item)"
          class="flex flex-wrap items-center justify-between gap-2 rounded border border-border-subtle p-2"
        >
          <p class="m-0 flex flex-col gap-1 text-sm">
            <span> {{ kindLabel(item.kind) }} · {{ bindingScope(item) }} </span>
            <span class="break-all text-text-secondary">
              {{ versionLabel(item) }}
            </span>
            <RouterLink
              v-if="candidate?.pipeline_id"
              :to="`/modeling/pipelines/${candidate.pipeline_id}`"
              class="text-sm text-accent-on-surface"
            >
              打开工作流
            </RouterLink>
          </p>
          <DtButton
            v-if="maySave"
            size="sm"
            :disabled="saving || editingSets"
            @click="remove(item)"
          >
            解除
          </DtButton>
        </li>
      </ul>
      <p v-else-if="!error" class="m-0 text-sm text-text-secondary">
        尚无工作流绑定。
      </p>
      <DtSelect
        v-if="maySave && !editingSets && (!error || dirty)"
        v-model="selected"
        label="可绑定版本"
        :display="{
          placeholder: versionChoices.length
            ? '选择已发布版本'
            : '暂无可用版本',
        }"
        :options="versionChoices"
        :disabled="saving || versionChoices.length === 0"
      >
        <template #actions>
          <DtButton
            variant="outline"
            intent="neutral"
            :disabled="saving || !selected"
            @click="setBinding"
          >
            选用
          </DtButton>
          <DtButton :disabled="saving || !dirty" @click="save"
            >保存绑定</DtButton
          >
        </template>
      </DtSelect>
      <WorkflowCandidateDetails
        v-if="selectedVersion && maySave"
        :candidate="selectedVersion"
      />
    </template>
  </section>
</template>
