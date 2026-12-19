<script setup lang="ts">
/**
 * @fileoverview 点位绑定页签：往哪台实例、哪些点位下发。
 *
 * ⚠ 版面上只有**一张绑定表**：区域推荐点位与各组合的时间点位是同一件事
 * （一个目标 → 一个点位），差别只在数据类型。拆成两块的话，同一件事在页面上
 * 有两种排布，眼睛得来回换一次坐标系。
 * ⚠ **「没绑齐就不发布」必须在这里说出来**：后端确实会跳过，但页面上开关是
 * 开的、点位是空的，没有任何地方讲过它其实没在发。
 * ⚠ 节点选择器只列类型对得上、且可写的那些：让用户点了保存才被拒，等于让他
 * 猜哪个点位能用。
 */
import { computed } from 'vue'
import type {
  AcModelPredictionMode,
  DtSelectOption,
  OpcuaNode,
} from '@dt/contracts'
import {
  DtButton,
  DtNotice,
  DtSelect,
  DtSpinner,
  DtSwitch,
  DtTag,
  useConfirm,
} from '@dt/ui'

import {
  PUBLISH_STATUS_VIEW,
  boundCount,
  durationOptions,
  nodeLabel,
  orphanedBindings,
  recommendationOptions,
} from '@/features/hvac/publication'
import { hasStartup, hasShutdown } from '@/features/hvac/modelView'
import DirectorySelect from '@/components/directory/DirectorySelect.vue'
import { getNode, listNodes } from '@/api/opcua'
import { useDirectoryLabels } from '@/composables/useDirectoryLabels'
import { formatSince } from '@/utils/datetime'
import PublishResultList from './PublishResultList.vue'
import type { PublicationController } from '../scripts/usePublication'

/** 区域推荐那一行的行键。⚠ 与任何 set_key 都不会撞：组合键里没有空格。 */
const REGION_ROW = ' region '
const LOSS_ROW = ' shutdown loss '

const props = defineProps<{
  publication: PublicationController
  mode?: AcModelPredictionMode | undefined
}>()
const emit = defineEmits<{ saved: []; unbound: []; published: [] }>()

const state = computed(() => props.publication)

const instanceOptions = computed<DtSelectOption[]>(() =>
  state.value.instances.value.map((instance) => ({
    value: instance.id,
    label: instance.name,
  })),
)

/** 一行绑定：绑什么、只能绑什么类型、现在绑到了哪个点位。 */
interface BindingRow {
  key: string
  target: string
  dataType: string
  optionsOf: (nodes: OpcuaNode[]) => DtSelectOption[]
  nodeId: string
}

const rows = computed<BindingRow[]>(() => {
  const region: BindingRow = {
    key: REGION_ROW,
    target: '区域推荐',
    dataType: 'string',
    optionsOf: recommendationOptions,
    nodeId: state.value.draft.value.recommendationNodeId,
  }
  const loss: BindingRow = {
    key: LOSS_ROW,
    target: '全停至失标（分钟）',
    dataType: 'float / double',
    optionsOf: durationOptions,
    nodeId: state.value.draft.value.shutdownLossNodeId,
  }
  if (!hasStartup(props.mode)) return [loss]
  return [
    ...(hasShutdown(props.mode) ? [loss] : []),
    region,
    ...state.value.servingKeys.value.map((key) => ({
      key,
      target: key,
      dataType: 'float / double',
      optionsOf: durationOptions,
      nodeId: state.value.draft.value.setNodes[key] ?? '',
    })),
  ]
})

const savedLabels = computed(() => {
  const labels = new Map<string, string>()
  const saved = state.value.saved.value
  if (!saved || saved.opcua_instance_id !== state.value.draft.value.instanceId)
    return labels
  if (saved.recommendation_node_id)
    labels.set(
      saved.recommendation_node_id,
      saved.recommendation_identifier ?? saved.recommendation_node_id,
    )
  if (saved.shutdown_loss_node_id)
    labels.set(
      saved.shutdown_loss_node_id,
      saved.shutdown_loss_identifier ?? saved.shutdown_loss_node_id,
    )
  for (const binding of saved.set_bindings)
    labels.set(binding.node_id, binding.identifier)
  return labels
})
const foundLabels = useDirectoryLabels(
  () =>
    rows.value
      .map((row) => row.nodeId)
      .filter((id) => !state.value.nodeLabels.value.has(id)),
  async (id, signal) => {
    const node = await getNode(state.value.draft.value.instanceId, id, signal)
    return nodeLabel(node)
  },
)
const selectedLabels = computed(
  () =>
    new Map([
      ...savedLabels.value,
      ...foundLabels.value,
      ...state.value.nodeLabels.value,
    ]),
)
function readNodes(q: string, page: number, signal: AbortSignal) {
  return listNodes(
    state.value.draft.value.instanceId,
    { q: q || undefined, page, size: 200 },
    signal,
  )
}
function rememberNode(node: OpcuaNode, label: string): void {
  state.value.nodeLabels.value = new Map(state.value.nodeLabels.value).set(
    node.id,
    label,
  )
}

const orphans = computed(() => orphanedBindings(state.value.saved.value))
const bound = computed(() =>
  boundCount(state.value.draft.value, state.value.servingKeys.value),
)
const total = computed(() => state.value.servingKeys.value.length)
const lastStatus = computed(() => {
  const status = state.value.saved.value?.last_status
  return status ? PUBLISH_STATUS_VIEW[status] : null
})
const lastSince = computed(() => {
  const at = state.value.saved.value?.last_published_at
  return at ? formatSince(at) : '尚未下发'
})
/** 选中实例此刻在不在跑——不在跑时写值会整条失败。 */
const isInstanceStopped = computed(() => {
  const chosen = state.value.instances.value.find(
    (instance) => instance.id === state.value.draft.value.instanceId,
  )
  return chosen !== undefined && !chosen.is_running
})

function pick(key: string, nodeId: string): void {
  if (key === REGION_ROW)
    state.value.selectModelNode('recommendationNodeId', nodeId)
  else if (key === LOSS_ROW)
    state.value.selectModelNode('shutdownLossNodeId', nodeId)
  else state.value.selectSetNode(key, nodeId)
}

async function save(): Promise<void> {
  if (await state.value.save()) emit('saved')
}

const confirm = useConfirm()

async function unbind(): Promise<void> {
  if (state.value.isSaving.value || state.value.isPublishing.value) return
  const agreed = await confirm.ask({
    title: '解绑点位',
    message: '解绑后将停止自动下发，点位当前值保持不变。',
    confirmText: '解绑',
    danger: true,
  })
  if (!agreed) return
  if (await state.value.unbind()) emit('unbound')
}

async function publishNow(): Promise<void> {
  if (await state.value.publishNow()) emit('published')
}
</script>

<template>
  <div class="flex w-full min-w-0 max-w-6xl flex-col gap-4">
    <!-- ⚠ 没训练成功过的模型照样能存绑定并自动下发，写进点位的却是「无预测」
         占位值与 -1；必须说在前面 -->
    <DtNotice
      v-if="hasStartup(mode) && !state.hasArtifact.value"
      intent="warning"
    >
      开机模型尚未训练成功，开机点位将收到「无预测」占位值。
    </DtNotice>
    <DtNotice
      v-if="!state.isPublicationConfirmed.value && !state.isLoading.value"
      intent="danger"
    >
      <div class="flex flex-wrap items-center gap-2">
        <span>{{
          state.readError.value ?? '读取发布配置后才能保存绑定。'
        }}</span>
        <DtButton size="sm" variant="outline" @click="state.load()">
          重新读取绑定
        </DtButton>
      </div>
    </DtNotice>
    <DtNotice v-if="state.error.value" intent="danger">
      {{ state.error.value }}
    </DtNotice>

    <!-- 下发目标：实例、开关与心跳收在一条里，它们回答的是同一个问题 -->
    <section
      class="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-border-subtle bg-surface-raised p-4"
    >
      <label class="flex items-center gap-2">
        <span class="shrink-0 text-xs text-text-disabled">实例</span>
        <DtSelect
          class="w-56"
          size="sm"
          :model-value="state.draft.value.instanceId"
          :options="instanceOptions"
          aria-label="OPC UA 实例"
          :display="{ placeholder: '选择一台服务器' }"
          @update:model-value="state.selectInstance($event)"
        />
      </label>

      <label class="flex items-center gap-2">
        <DtSwitch
          :model-value="state.draft.value.isEnabled"
          @update:model-value="state.setEnabled($event)"
        />
        <span class="text-xs text-text-secondary">自动下发 · 每 60 秒</span>
      </label>

      <div class="ml-auto flex items-center gap-2">
        <DtSpinner v-if="state.isLoading.value" :size="12" />
        <DtTag v-if="lastStatus" size="sm" :intent="lastStatus.intent">
          {{ lastStatus.label }}
        </DtTag>
        <span class="text-2xs text-text-disabled">{{ lastSince }}</span>
      </div>
    </section>

    <DtNotice v-if="isInstanceStopped" intent="warning" icon="alert-triangle">
      OPC UA 实例未运行，自动下发将失败。请先在「OPC UA 服务端」启动该实例。
    </DtNotice>
    <DtNotice v-if="state.saved.value?.last_error" intent="danger">
      {{ state.saved.value.last_error }}
    </DtNotice>

    <!-- 绑定表。⚠ 三列用 grid 而不是每行各自 flex：只有共享列宽，
         目标、类型与选择器在行与行之间才对得齐 -->
    <section
      v-if="state.draft.value.instanceId"
      class="flex flex-col gap-2 rounded-lg border border-border-subtle bg-surface-raised p-4"
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-base font-semibold text-text-primary">点位绑定</span>
        <span
          v-if="hasStartup(mode)"
          class="text-2xs"
          :class="
            state.isFullyBound.value
              ? 'text-text-disabled'
              : 'text-state-warning'
          "
        >
          {{ bound }} / {{ total }} 个组合已绑
          {{ state.isFullyBound.value ? '' : '· 绑齐之前不会自动下发' }}
        </span>
      </div>

      <DtNotice
        v-if="hasStartup(mode) && hasShutdown(mode) && total === 0"
        intent="warning"
      >
        当前模型未配置开机服务组合，可单独绑定全停至失标时长。
      </DtNotice>

      <p class="m-0 text-xs text-text-secondary">
        <template v-if="hasShutdown(mode)"
          >全停至失标按同步实测和绑定的失标工作流计算，缺少读数或适用版本时写入
          -1。</template
        >
        <template v-if="hasStartup(mode)"
          >配置开机推荐时，需同时绑定区域推荐和全部服务组合。</template
        >
      </p>
      <div
        class="mt-1 grid grid-cols-[minmax(10rem,1fr)_9rem_minmax(16rem,2fr)] items-center gap-x-4 gap-y-3"
      >
        <span class="text-xs text-text-secondary">预测内容</span>
        <span class="text-xs text-text-secondary">数据类型</span>
        <span class="text-xs text-text-secondary">OPC UA 点位</span>
        <template
          v-for="row in rows"
          :key="state.draft.value.instanceId + row.key"
        >
          <span class="break-all font-mono text-sm text-text-primary">
            {{ row.target }}
          </span>
          <DtTag class="justify-self-start" mono size="sm">{{
            row.dataType
          }}</DtTag>
          <DirectorySelect
            size="sm"
            :model-value="row.nodeId"
            :read-page="readNodes"
            :options-of="row.optionsOf"
            :aria-label="`${row.target} 的点位`"
            :display="{
              selectedLabel: selectedLabels.get(row.nodeId) ?? row.nodeId,
              placeholder: '未绑定',
              searchPlaceholder: '搜索点位名称或标识',
              clearLabel: '未绑定',
            }"
            @select="rememberNode"
            @update:model-value="pick(row.key, $event)"
          />
        </template>
      </div>
    </section>

    <section
      v-if="hasStartup(mode) && orphans.length > 0"
      class="flex flex-col gap-1 rounded-lg border border-border-subtle bg-surface-raised p-4"
    >
      <span class="text-xs text-state-warning">
        已失效的绑定
        <span class="ml-1 text-2xs font-normal text-text-disabled">
          以下绑定已不属于当前服务组合，保存时将移除。
        </span>
      </span>
      <span
        v-for="item in orphans"
        :key="item.set_key"
        class="font-mono text-2xs text-text-disabled"
      >
        {{ item.set_key }} → {{ item.identifier }}
      </span>
    </section>

    <div class="flex flex-wrap items-center gap-2">
      <DtButton
        class="mr-auto"
        size="sm"
        variant="ghost"
        intent="danger"
        :disabled="
          !state.isPublicationConfirmed.value ||
          state.saved.value === null ||
          state.isSaving.value ||
          state.isPublishing.value
        "
        @click="unbind"
      >
        解绑
      </DtButton>
      <DtButton
        size="sm"
        variant="outline"
        :disabled="
          !state.isPublicationConfirmed.value ||
          state.saved.value === null ||
          !state.saved.value.is_fully_bound ||
          (!state.hasArtifact.value &&
            !state.saved.value.shutdown_loss_node_id) ||
          state.isPublishing.value ||
          state.isSaving.value
        "
        @click="publishNow"
      >
        <DtSpinner v-if="state.isPublishing.value" :size="12" />
        立刻下发一次
      </DtButton>
      <DtButton
        size="sm"
        :disabled="
          !state.isPublicationConfirmed.value ||
          !state.isDirty.value ||
          state.isSaving.value ||
          state.isPublishing.value ||
          state.draft.value.instanceId === ''
        "
        @click="save"
      >
        保存绑定
      </DtButton>
    </div>

    <PublishResultList
      v-if="state.publishResult.value"
      :result="state.publishResult.value"
    />
  </div>
</template>
