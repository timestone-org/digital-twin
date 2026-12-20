<script setup lang="ts">
/** @fileoverview 浏览与管理实例地址空间节点及配置。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type {
  OpcuaInstance,
  OpcuaNode,
  OpcuaNodeCreateInput,
  OpcuaNodeUpdateInput,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtIcon,
  DtInput,
  DtPageState,
  DtResizableLayout,
  DtSpinner,
  useConfirm,
  useToast,
  DtIconButton,
} from '@dt/ui'

import * as opcua from '@/api/opcua'
import PermGuard from '@/components/PermGuard.vue'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { pendingSummary } from '../../scripts/pendingFields'
import {
  ancestorIds,
  buildNodeTree,
  expandableIds,
  filterNodeTree,
  visibleRows,
} from '../scripts/nodeTree'
import NodeDetailPanel from './NodeDetailPanel.vue'
import NodeFormDialog from './NodeFormDialog.vue'
import NodeTree from './NodeTree.vue'

const props = defineProps<{ instance: OpcuaInstance }>()
const emit = defineEmits<{ 'configuration-changed': [] }>()

const toast = useToast()
const confirm = useConfirm()
const raced = useRacedFetch()

const NODE_PAGE_SIZE = 200 // 单页读取的节点数量

const nodes = ref<OpcuaNode[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const selectedId = ref<string | null>(null)
const formOpen = ref(false)
const editing = ref<OpcuaNode | null>(null)
const mutating = ref(false)
const keyword = ref('')
const expanded = ref<ReadonlySet<string>>(new Set())
let active = true

const instanceId = computed(() => props.instance.id)
const roots = computed(() => buildNodeTree(nodes.value))
const searching = computed(() => keyword.value.trim() !== '')
const filtered = computed(() => filterNodeTree(roots.value, keyword.value))
const rows = computed(() =>
  visibleRows(filtered.value, expanded.value, searching.value),
)
const matchCount = computed(
  () => visibleRows(filtered.value, new Set(), true).length,
)
const selected = computed(
  () => nodes.value.find((node) => node.id === selectedId.value) ?? null,
)
const parentName = computed(() => {
  const parentId = selected.value?.parent_id ?? null
  if (parentId === null) return null
  return nodes.value.find((node) => node.id === parentId)?.browse_name ?? null
})

/** 展开地址空间树中的全部父节点。 */
function expandAll(): void {
  expanded.value = new Set(expandableIds(roots.value))
}

/** 折叠地址空间树中的全部节点。 */
function collapseAll(): void {
  expanded.value = new Set()
}

/**
 * 切换指定节点的展开状态。
 * @param nodeId 目标节点标识
 */
function toggle(nodeId: string): void {
  const next = new Set(expanded.value)
  if (next.has(nodeId)) next.delete(nodeId)
  else next.add(nodeId)
  expanded.value = next
}

/**
 * 设置指定节点的展开状态。
 * @param nodeId 目标节点标识
 * @param open 是否展开
 */
function setExpanded(nodeId: string, open: boolean): void {
  const next = new Set(expanded.value)
  if (open) next.add(nodeId)
  else next.delete(nodeId)
  expanded.value = next
}

watch(selectedId, (id) => {
  if (id === null) return
  const trail = ancestorIds(roots.value, id)
  if (trail.length === 0) return
  const next = new Set(expanded.value)
  for (const ancestor of trail) next.add(ancestor)
  expanded.value = next
})

/** 读取地址空间节点失败时抛出的错误。 */
class AddressSpaceReadError extends Error {}

const CHANGED_TREE_MESSAGE = '节点列表在读取期间发生变化，请刷新后重试。' // 地址空间并发变化提示

/**
 * 分页读取实例的完整地址空间节点列表。
 * @param id 实例标识
 * @param signal 请求取消信号
 */
async function listAddressSpace(
  id: string,
  signal: AbortSignal,
): Promise<OpcuaNode[]> {
  const first = await opcua.listNodes(
    id,
    { page: 1, size: NODE_PAGE_SIZE },
    signal,
  )
  const all = new Map(first.items.map((node) => [node.id, node]))
  const lastPage = Math.ceil(first.total / first.size)
  if (lastPage > 1 && !first.revision) {
    throw new AddressSpaceReadError(
      '服务端需支持同版本分页才能读取完整地址空间。',
    )
  }
  for (let page = 2; page <= lastPage; page += 1) {
    signal.throwIfAborted()
    const next = await opcua.listNodes(
      id,
      { page, size: NODE_PAGE_SIZE },
      signal,
    )
    if (
      next.revision !== first.revision ||
      next.total !== first.total ||
      next.page !== page ||
      next.size !== first.size
    ) {
      throw new AddressSpaceReadError(CHANGED_TREE_MESSAGE)
    }
    for (const node of next.items) all.set(node.id, node)
  }
  if (all.size !== first.total)
    throw new AddressSpaceReadError(CHANGED_TREE_MESSAGE)
  return [...all.values()]
}

/**
 * 加载实例地址空间并更新当前选中节点。
 * @param preferredId 加载完成后优先选中的节点标识
 */
async function loadNodes(preferredId?: string): Promise<void> {
  loading.value = true
  error.value = null
  const id = instanceId.value
  await raced.run((signal) => listAddressSpace(id, signal), {
    ok: (items) => {
      nodes.value = items
      expanded.value = new Set(expandableIds(buildNodeTree(items)))
      const wanted = preferredId ?? selectedId.value
      selectedId.value =
        items.find((node) => node.id === wanted)?.id ?? items[0]?.id ?? null
    },
    fail: (caught) => {
      error.value =
        caught instanceof AddressSpaceReadError
          ? caught.message
          : describeError(caught)
      nodes.value = []
    },
    settled: () => (loading.value = false),
  })
}

/**
 * 串行执行一次节点配置变更操作。
 * @param change 接收实例标识的变更回调
 */
async function changeConfiguration(
  change: (id: string) => Promise<void>,
): Promise<void> {
  if (mutating.value) return
  mutating.value = true
  try {
    await change(instanceId.value)
  } catch (caught) {
    toast.error(describeError(caught))
  } finally {
    mutating.value = false
  }
}

/**
 * 打开新建或编辑节点表单。
 * @param node 待编辑的节点，新建时为 null
 */
function openForm(node: OpcuaNode | null): void {
  editing.value = node
  formOpen.value = true
}

/**
 * 提示配置变更结果并通知父组件刷新实例信息。
 * @param fields 需重启后生效的字段列表
 * @param message 无待生效字段时的提示文案
 */
function showSuccess(fields: readonly string[], message: string): void {
  toast.success(fields.length > 0 ? pendingSummary(fields) : message)
  emit('configuration-changed')
}

/**
 * 创建新节点并刷新地址空间。
 * @param input 新建节点参数
 */
async function createNode(input: OpcuaNodeCreateInput): Promise<void> {
  await changeConfiguration(async (id) => {
    const result = await opcua.createNode(id, input)
    if (!active || id !== instanceId.value) return
    formOpen.value = false
    showSuccess(
      result.pending_fields,
      props.instance.is_running
        ? '节点已创建，上位机当前即可浏览到'
        : '节点已创建',
    )
    await loadNodes(result.node.id)
  })
}

/**
 * 更新指定节点的配置。
 * @param node 目标节点
 * @param input 待更新的配置字段
 */
async function updateNode(
  node: OpcuaNode,
  input: OpcuaNodeUpdateInput,
): Promise<void> {
  await changeConfiguration(async (id) => {
    const result = await opcua.updateNode(id, node.id, input)
    if (!active || id !== instanceId.value) return
    formOpen.value = false
    nodes.value = nodes.value.map((item) =>
      item.id === node.id ? result.node : item,
    )
    showSuccess(result.pending_fields, '节点配置已保存')
  })
}

/**
 * 经用户确认后删除指定节点并刷新地址空间。
 * @param node 待删除的节点
 */
async function removeNode(node: OpcuaNode): Promise<void> {
  await changeConfiguration(async (id) => {
    const ok = await confirm.ask({
      title: '删除节点',
      message: `删除「${node.browse_name}」会一并移除它的子节点。删除后，上位机将无法浏览或读取这些节点。`,
      confirmText: '删除',
      danger: true,
    })
    if (!ok || !active || id !== instanceId.value) return
    await opcua.deleteNode(id, node.id)
    if (!active || id !== instanceId.value) return
    if (selectedId.value === node.id) selectedId.value = node.parent_id
    showSuccess([], '节点已删除')
    await loadNodes()
  })
}

watch(
  instanceId,
  () => {
    formOpen.value = false
    selectedId.value = null
    nodes.value = []
    void loadNodes()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  active = false
  raced.cancel()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <DtResizableLayout
      class="min-h-0 flex-1"
      storage-key="dt.opcua-node-explorer.layout"
      :stack-at="800"
      :panes="[
        { id: 'tree', label: '地址空间', size: 35, minSize: 240 },
        { id: 'detail', label: '节点详情', size: 65, minSize: 280 },
      ]"
    >
      <template #tree>
        <DtCard class="flex min-h-0 flex-1 flex-col">
          <div class="mb-3 flex items-center justify-between gap-2">
            <h3 class="m-0 text-sm font-medium">地址空间</h3>
            <PermGuard :codes="[PERMISSION_CODES.opcuaManage]">
              <DtIconButton
                size="sm"
                variant="outline"
                intent="primary"
                icon="plus"
                label="新建节点"
                :disabled="mutating || loading"
                @click="openForm(null)"
              />
            </PermGuard>
          </div>

          <div class="mb-2 flex items-center gap-1">
            <DtInput
              v-model="keyword"
              class="flex-1"
              size="sm"
              aria-label="搜索节点"
              placeholder="按浏览名称、标识或 NodeId 搜索"
            >
              <template #leading><DtIcon name="search" :size="14" /></template>
            </DtInput>
            <DtButton
              size="sm"
              variant="ghost"
              aria-label="全部展开"
              @click="expandAll"
            >
              <DtIcon name="chevron-down" :size="14" />
            </DtButton>
            <DtButton
              size="sm"
              variant="ghost"
              aria-label="全部折叠"
              @click="collapseAll"
            >
              <DtIcon name="chevron-up" :size="14" />
            </DtButton>
          </div>

          <DtSpinner v-if="loading" />
          <DtPageState
            v-else-if="error"
            :error="error"
            :empty="false"
            @retry="loadNodes()"
          />
          <DtEmpty
            v-else-if="nodes.length === 0"
            title="暂无节点"
            hint="创建变量节点后，可按访问权限向上位机提供数据。"
          />
          <DtEmpty
            v-else-if="rows.length === 0"
            title="没有匹配的节点"
            hint="请调整关键词，或按标识、NodeId 搜索。"
          />
          <NodeTree
            v-else
            class="min-h-0 flex-1"
            :rows="rows"
            :selected-id="selectedId"
            @select="selectedId = $event"
            @toggle="toggle"
            @expand="setExpanded($event, true)"
            @collapse="setExpanded($event, false)"
          />

          <p
            v-if="!loading && !error"
            class="m-0 mt-2 text-2xs text-text-disabled"
          >
            <span v-if="searching"
              >命中 {{ matchCount }} / {{ nodes.length }} 个节点</span
            >
            <span v-else>共 {{ nodes.length }} 个节点</span>
          </p>
        </DtCard>
      </template>
      <template #detail>
        <DtCard class="min-h-0 flex-1 overflow-auto">
          <DtEmpty
            v-if="selected === null"
            title="请选择节点"
            hint="请在左侧节点树中选择节点，也可使用方向键切换。"
          />
          <NodeDetailPanel
            v-else
            :instance-id="instance.id"
            :is-running="instance.is_running"
            :has-pending-restart="instance.has_pending_restart"
            :node="selected"
            :parent-name="parentName"
            :config-busy="mutating || loading"
            @edit="openForm"
            @remove="removeNode"
          />
        </DtCard>
      </template>
    </DtResizableLayout>
    <NodeFormDialog
      v-model="formOpen"
      :nodes="nodes"
      :edit-node="editing"
      :busy="mutating"
      @create="createNode"
      @update="updateNode"
    />
  </div>
</template>
