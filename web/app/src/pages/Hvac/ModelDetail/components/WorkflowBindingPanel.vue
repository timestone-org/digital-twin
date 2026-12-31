<script setup lang="ts">
/** @fileoverview 将房间、单机或组合预测绑定到已发布的分析模型版本。 */

import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  PERMISSION_CODES,
  type AcModel,
  type AcWorkflowBinding,
  type AcWorkflowBindingInput,
  type AcWorkflowCandidate,
} from '@dt/contracts'
import { DtButton, DtNotice, DtPageState, DtSelect } from '@dt/ui'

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
const emit = defineEmits<{
  updated: [model: AcModel]
  dirty: [value: boolean]
}>()
const auth = useAuthStore()
const read = useRacedFetch()
const mayChoose = computed(() => auth.can([PERMISSION_CODES.modelingView]))
const maySave = computed(() =>
  auth.can([PERMISSION_CODES.acManage, PERMISSION_CODES.modelingPublish]),
)
const bindings = ref<AcWorkflowBinding[]>([])
const options = ref<AcWorkflowCandidate[]>([])
const replacement = ref<AcWorkflowBinding | null>(null)
/**
 * 判断当前模型预测模式是否支持指定绑定类型。
 * @param kind 工作流绑定类型
 */
function acceptsKind(kind: AcWorkflowBinding['kind']): boolean {
  const mode = props.model?.prediction_mode
  return kind === 'hvac_startup' ? hasStartup(mode) : hasShutdown(mode)
}
const allowedOptions = computed(() =>
  options.value.filter((option) => acceptsKind(option.kind)),
)
const versionChoices = computed(() =>
  allowedOptions.value
    .filter(
      (option) => !replacement.value || sameScope(option, replacement.value),
    )
    .map((option) => ({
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
      pipelineId:
        item.assessment?.pipeline_id ??
        candidatesById.value.get(item.model_version_id)?.pipeline_id,
    })),
)
const loading = ref(false)
const saving = ref(false)
const editingSets = ref(false)
const setsDirty = ref(false)
const dirty = ref(false)
const error = ref('')
const saved = ref(false)
const hasUnsaved = computed(() => dirty.value || setsDirty.value)
watch(hasUnsaved, (value) => emit('dirty', value), { immediate: true })

/**
 * 获取工作流绑定类型的显示名称。
 * @param kind 工作流绑定类型
 */
function kindLabel(kind: AcWorkflowBinding['kind']): string {
  const labels: Record<AcWorkflowBinding['kind'], string> = {
    hvac_startup: '开机达标时间',
    hvac_shutdown: '停机后保持达标时间',
    hvac_shutdown_loss: '关机至首次失标时间',
  }
  return labels[kind]
}

/**
 * 获取绑定记录对应的模型版本显示名称。
 * @param item 工作流绑定记录
 */
function versionLabel(item: AcWorkflowBinding): string {
  const assessment = item.assessment
  if (assessment?.name && assessment.version != null)
    return `${assessment.name} · v${assessment.version}`
  const match = candidatesById.value.get(item.model_version_id)
  return match ? `${match.name} · v${match.version}` : item.model_version_id
}

/**
 * 获取绑定记录的适用范围文案。
 * @param item 工作流绑定记录
 */
function bindingScope(item: AcWorkflowBinding): string {
  return item.running_set?.join(' + ') ?? item.serial ?? '整个房间'
}

/**
 * 获取指定服务组合生效的开机工作流来源说明。
 * @param group 服务组合机组列表
 */
function startupSource(group: string[]): string {
  const key = JSON.stringify([...group].sort())
  const startup = bindings.value.filter(
    (item) =>
      item.kind === 'hvac_startup' &&
      (item.assessment?.is_eligible ??
        candidatesById.value.has(item.model_version_id)),
  )
  const exact = startup.find(
    (item) =>
      JSON.stringify(item.running_set ?? (item.serial ? [item.serial] : [])) ===
      key,
  )
  const fallback = startup.find((item) => !item.serial && !item.running_set)
  const binding = exact ?? fallback
  return binding
    ? `${exact ? '专用工作流' : '房间工作流'} · ${versionLabel(binding)}`
    : '未确认适用的工作流，按内置预测条件处理'
}

/**
 * 同步更新后的模型信息并重新加载工作流绑定。
 * @param model 更新后的模型信息
 */
async function updated(model: AcModel): Promise<void> {
  emit('updated', model)
  await load()
}

/**
 * 生成工作流绑定作用域的唯一标识键。
 * @param item 工作流绑定记录
 */
function bindingKey(item: AcWorkflowBinding): string {
  return JSON.stringify([item.kind, item.serial, item.running_set ?? null])
}

/**
 * 判断两条工作流绑定记录的作用域是否一致。
 * @param left 左侧绑定记录
 * @param right 右侧绑定记录
 */
function sameScope(left: AcWorkflowBinding, right: AcWorkflowBinding): boolean {
  return bindingKey(left) === bindingKey(right)
}

/**
 * 切换待替换的工作流绑定目标并清空当前下拉选择。
 * @param item 待替换的绑定记录，为空时取消替换筛选
 */
function chooseReplacement(item: AcWorkflowBinding | null): void {
  replacement.value = item
  selected.value = ''
}

/**
 * 将工作流绑定记录转换为保存请求参数。
 * @param item 工作流绑定记录
 */
function bindingInput(item: AcWorkflowBinding): AcWorkflowBindingInput {
  const { kind, serial, model_version_id, running_set } = item
  return {
    kind,
    serial,
    model_version_id,
    ...(running_set ? { running_set } : {}),
  }
}

/** 将当前选中的候选版本写入待保存的绑定列表。 */
function setBinding(): void {
  const choice = selectedVersion.value
  if (!choice || (replacement.value && !sameScope(choice, replacement.value)))
    return
  bindings.value = [
    ...bindings.value.filter((item) => !sameScope(item, choice)),
    { ...bindingInput(choice), serial: choice.serial },
  ]
  chooseReplacement(null)
  dirty.value = true
  saved.value = false
}

/**
 * 从待保存的绑定列表中移除指定绑定记录。
 * @param item 待移除的绑定记录
 */
function remove(item: AcWorkflowBinding): void {
  bindings.value = bindings.value.filter(
    (candidate) => !sameScope(candidate, item),
  )
  dirty.value = true
  saved.value = false
}

/** 加载当前模型的工作流绑定与可用候选版本。 */
async function load(): Promise<void> {
  dirty.value = false
  chooseReplacement(null)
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

/** 保存当前修改后的工作流绑定列表。 */
async function save(): Promise<void> {
  if (!maySave.value || !dirty.value || saving.value) return
  saving.value = true
  error.value = ''
  saved.value = false
  try {
    bindings.value = await saveAcWorkflowBindings(props.modelId, {
      bindings: bindings.value.map(bindingInput),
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
onBeforeUnmount(() => {
  read.cancel()
  emit('dirty', false)
})
</script>

<template>
  <section
    class="flex w-full min-w-0 flex-col gap-4 rounded-lg border border-border-subtle bg-surface-raised p-5"
  >
    <header
      class="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle pb-3"
    >
      <h2 class="m-0 text-base font-semibold">工作流绑定</h2>
      <div
        v-if="mayChoose"
        class="flex flex-wrap items-center gap-4 text-sm text-accent-on-surface"
      >
        <RouterLink
          class="hover:underline"
          to="/modeling/pipelines?folder=hvac"
        >
          <span>打开空调预测工作流</span>
        </RouterLink>
        <RouterLink class="hover:underline" to="/modeling/models">
          <span>查看分析模型版本</span>
        </RouterLink>
      </div>
    </header>
    <DtPageState v-if="loading" :loading="true" :empty="false" />
    <template v-else>
      <DtNotice v-if="error" intent="danger">
        <span class="inline-flex flex-wrap items-center gap-2">
          <span>{{ error }}</span>
          <DtButton v-if="!dirty" size="sm" variant="outline" @click="load">
            重试
          </DtButton>
        </span>
      </DtNotice>
      <p v-if="saved" role="status" class="m-0 text-sm text-text-secondary">
        工作流绑定已保存
      </p>
      <template v-if="model && hasStartup(model.prediction_mode) && !error">
        <h3 class="m-0 text-base font-semibold">服务组合与开机工作流</h3>
        <p class="m-0 text-xs text-text-secondary">
          优先使用组合或单机绑定，其次使用房间绑定。实际生效的模型见本次推荐结果。
        </p>
        <ul
          class="m-0 grid w-full list-none gap-3 p-0"
          :class="{ 'sm:grid-cols-2': model.serving_sets.length > 1 }"
        >
          <li
            v-for="group in model.serving_sets"
            :key="JSON.stringify(group)"
            class="flex min-w-0 flex-col gap-2 rounded-md border border-border-subtle bg-surface-sunken p-3"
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
          @dirty="setsDirty = $event"
          @saved="updated"
        />
      </template>
      <ul
        v-if="boundVersions.length"
        class="m-0 flex list-none flex-col gap-2 p-0"
      >
        <li
          v-for="{ item, pipelineId } in boundVersions"
          :key="bindingKey(item)"
          class="flex flex-wrap items-center gap-3 rounded-md border border-border-subtle p-3"
        >
          <p class="m-0 flex min-w-0 flex-1 flex-col gap-1 text-sm">
            <span> {{ kindLabel(item.kind) }} · {{ bindingScope(item) }} </span>
            <span class="break-all text-text-secondary">
              {{ versionLabel(item) }}
            </span>
            <span
              v-if="item.assessment?.is_eligible === false"
              class="text-state-warning"
            >
              当前不可用：{{ item.assessment.reason }}
            </span>
            <span
              v-else-if="item.assessment?.is_eligible"
              class="text-text-secondary"
            >
              当前配置适用
            </span>
            <span v-else class="text-text-secondary">待确认适用状态</span>
            <RouterLink
              v-if="mayChoose && pipelineId"
              :to="`/modeling/pipelines/${pipelineId}`"
              class="text-sm text-accent-on-surface"
            >
              打开工作流
            </RouterLink>
          </p>
          <DtButton
            v-if="maySave && item.assessment?.is_eligible === false"
            size="sm"
            variant="outline"
            :disabled="saving || editingSets"
            @click="chooseReplacement(item)"
          >
            选择替换版本
          </DtButton>
          <DtButton
            v-if="maySave"
            intent="danger"
            variant="ghost"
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
      <div v-if="replacement" class="flex items-center gap-2 text-sm">
        <span>
          替换 {{ kindLabel(replacement.kind) }} ·
          {{ bindingScope(replacement) }}
        </span>
        <DtButton size="sm" variant="ghost" @click="chooseReplacement(null)">
          显示全部版本
        </DtButton>
      </div>
      <div
        v-if="maySave && !editingSets && (!error || dirty)"
        class="flex flex-wrap items-end gap-3 border-t border-border-subtle pt-3"
      >
        <DtSelect
          v-model="selected"
          class="min-w-0 flex-1"
          label="可绑定版本"
          :display="{
            placeholder: versionChoices.length
              ? '选择已发布版本'
              : '暂无可用版本',
          }"
          :options="versionChoices"
          :disabled="saving || versionChoices.length === 0"
        />
        <DtButton
          variant="outline"
          intent="neutral"
          :disabled="saving || !selected"
          @click="setBinding"
        >
          选用
        </DtButton>
        <DtButton :disabled="!dirty" :loading="saving" @click="save">
          保存绑定
        </DtButton>
      </div>
      <WorkflowCandidateDetails
        v-if="selectedVersion && maySave"
        :candidate="selectedVersion"
      />
    </template>
  </section>
</template>
