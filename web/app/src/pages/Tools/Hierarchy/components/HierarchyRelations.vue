<script setup lang="ts">
/** @fileoverview 上下游关系浏览、表单连接和连接移除。 */
import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtEmpty,
  DtIcon,
  DtIconButton,
  DtNotice,
  DtSegmented,
  DtSelect,
  DtTag,
} from '@dt/ui'
import type { HierarchyEditor } from '../scripts/useHierarchyDocument'

const props = defineProps<{ editor: HierarchyEditor; readonly: boolean }>()
const emit = defineEmits<{ focus: [id: string] }>()

const direction = ref('downstream')
const targetId = ref('')
const node = computed(() => props.editor.selected.value)
const document = computed(() => props.editor.document.value)

const edge = computed(() =>
  document.value?.edges.find((item) => item.id === props.editor.edgeId.value),
)

const endpoints = computed(() =>
  edge.value
    ? [edge.value.source, edge.value.target].flatMap(
        (id) => document.value?.nodes.filter((item) => item.id === id) ?? [],
      )
    : [],
)

const groups = computed(() => [
  {
    key: 'upstream',
    label: '上游节点',
    icon: 'arrow-up',
    items: relatives(true),
  },
  {
    key: 'downstream',
    label: '下游节点',
    icon: 'arrow-down',
    items: relatives(false),
  },
])

const options = computed(() => {
  const current = node.value
  if (!current) return []
  const connected = new Set(
    relatives(direction.value === 'upstream').map((item) => item.node.id),
  )
  return (document.value?.nodes ?? [])
    .filter(
      (item) =>
        item.id !== current.id &&
        !connected.has(item.id) &&
        !(item.kind === 'junction' && current.kind === 'junction'),
    )
    .map((item) => ({ value: item.id, label: `${item.code} · ${item.name}` }))
})

const canConnect = computed(() =>
  options.value.some((item) => item.value === targetId.value),
)

watch([() => node.value?.id, direction], () => {
  targetId.value = ''
})

/**
 * 查询当前选中节点的上游或下游关联节点列表。
 * @param upstream 是否查询上游节点
 */
function relatives(upstream: boolean) {
  const current = node.value
  const value = document.value
  if (!current || !value) return []
  return value.edges.flatMap((connection) => {
    const isRelated = upstream
      ? connection.target === current.id
      : connection.source === current.id
    const relative = value.nodes.find(
      (item) => item.id === (upstream ? connection.source : connection.target),
    )
    return isRelated && relative ? [{ id: connection.id, node: relative }] : []
  })
}

/** 在当前节点与选定目标节点之间建立连接。 */
function connect() {
  if (props.readonly || !canConnect.value || !node.value) return
  const source = direction.value === 'upstream' ? targetId.value : node.value.id
  const target = direction.value === 'upstream' ? node.value.id : targetId.value
  props.editor.connect(source, target)
  if (
    document.value?.edges.some(
      (item) => item.source === source && item.target === target,
    )
  )
    targetId.value = ''
}

/**
 * 移除指定 ID 的节点连接。
 * @param id 待移除的连接 ID
 */
function disconnect(id: string) {
  const current = document.value
  if (!current || props.readonly) return
  props.editor.commit({
    ...current,
    edges: current.edges.filter((item) => item.id !== id),
  })
  if (props.editor.edgeId.value === id) props.editor.select([])
}
</script>

<template>
  <div v-if="edge" class="flex flex-col gap-3.5">
    <div class="flex items-center justify-between gap-2">
      <h3 class="m-0 text-sm font-semibold text-text-title">已选择连接</h3>
      <DtTag size="sm" intent="info">有向连接</DtTag>
    </div>

    <div
      class="flex flex-col items-stretch gap-2 rounded-md border border-border-subtle bg-surface-sunken/60 p-2.5"
    >
      <template v-for="(endpoint, index) in endpoints" :key="endpoint.id">
        <DtIcon
          v-if="index"
          name="arrow-down"
          :size="14"
          class="self-center text-accent-primary"
        />
        <DtButton
          size="sm"
          variant="outline"
          intent="neutral"
          block
          class="endpoint-btn"
          :title="`${endpoint.code} · ${endpoint.name}`"
          @click="emit('focus', endpoint.id)"
        >
          {{ endpoint.code }} · {{ endpoint.name }}
        </DtButton>
      </template>
    </div>

    <p class="m-0 text-xs leading-relaxed text-text-secondary">
      连接方向由上游指向下游。移除连接会保留两端节点。
    </p>

    <DtButton
      v-if="!readonly"
      size="sm"
      intent="danger"
      variant="outline"
      icon="trash"
      block
      @click="disconnect(edge.id)"
    >
      移除这条连接
    </DtButton>
  </div>

  <DtNotice v-else-if="editor.selectedIds.value.length > 1" intent="info">
    请选择单个节点查看和配置上下游关系。
  </DtNotice>

  <div v-else-if="node" class="flex flex-col gap-3.5">
    <div
      class="flex items-center gap-2.5 rounded-md border border-border-subtle bg-surface-sunken/60 px-3 py-2.5"
    >
      <DtIcon
        :name="node.kind === 'meter' ? 'gauge' : 'network'"
        :size="15"
        class="shrink-0 text-accent-primary"
      />
      <div class="min-w-0 flex-1">
        <h3
          class="m-0 truncate text-sm font-semibold text-text-title"
          :title="`${node.code} · ${node.name}`"
        >
          {{ node.code }} · {{ node.name }}
        </h3>
        <p class="m-0 mt-0.5 text-xs text-text-disabled">
          点击关联节点，可在画布中定位
        </p>
      </div>
    </div>

    <section
      v-if="!readonly"
      class="flex flex-col gap-2.5 rounded-md border border-border-subtle bg-surface-sunken/50 p-3"
    >
      <h4 class="inspector-heading">添加连接</h4>
      <DtSegmented
        v-model="direction"
        size="sm"
        :options="[
          { value: 'upstream', label: '添加上游' },
          { value: 'downstream', label: '添加下游' },
        ]"
        block
        aria-label="连接方向"
      />
      <DtSelect
        v-model="targetId"
        size="sm"
        :options="options"
        label="连接节点"
        :display="{ searchable: true, placeholder: '搜索并选择节点' }"
      />
      <DtButton
        size="sm"
        variant="soft"
        intent="primary"
        icon="link"
        block
        :disabled="!canConnect"
        @click="connect"
      >
        建立连接
      </DtButton>
      <p class="m-0 text-xs leading-relaxed text-text-disabled">
        支持多个上游；循环连接会被阻止。也可在画布中拖动输出端口到输入端口。
      </p>
    </section>

    <section
      v-for="group in groups"
      :key="group.key"
      class="flex flex-col gap-2"
    >
      <h4
        class="m-0 flex items-center gap-1.5 text-xs font-semibold text-text-secondary"
      >
        <DtIcon :name="group.icon" :size="14" class="text-accent-primary" />
        <span>{{ group.label }}</span>
        <DtTag size="sm" class="ml-auto">{{ group.items.length }}</DtTag>
      </h4>

      <div
        v-for="relative in group.items"
        :key="relative.id"
        class="relation-row"
      >
        <DtButton
          size="sm"
          variant="ghost"
          intent="neutral"
          class="relation-link min-w-0 flex-1"
          :title="`${relative.node.code} · ${relative.node.name}`"
          @click="emit('focus', relative.node.id)"
        >
          <span class="block truncate">
            {{ relative.node.code }} · {{ relative.node.name }}
          </span>
        </DtButton>
        <DtIconButton
          v-if="!readonly"
          size="sm"
          variant="ghost"
          intent="neutral"
          icon="close"
          :label="`移除与 ${relative.node.code} 的连接`"
          @click="disconnect(relative.id)"
        />
      </div>

      <p
        v-if="!group.items.length"
        class="m-0 rounded-md border border-dashed border-border-subtle bg-surface-sunken/30 px-3 py-2.5 text-center text-xs text-text-disabled"
      >
        暂无{{ group.label }}
      </p>
    </section>
  </div>

  <DtEmpty
    v-else
    icon="network"
    title="查看节点之间的关系"
    hint="选择一个节点或一条连接，即可查看上下游。"
  />
</template>

<style scoped lang="scss">
.inspector-heading {
  margin: 0;
  font-size: var(--font-size-caption);
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
}

.endpoint-btn {
  justify-content: flex-start;
  text-align: left;
}

.relation-row {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 4px;
  padding: 3px 4px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
  transition:
    border-color var(--motion-fast) ease,
    background-color var(--motion-fast) ease;

  &:hover {
    border-color: var(--border-default);
    background: rgba(var(--accent-primary-rgb), 0.05);
  }
}

.relation-link {
  justify-content: flex-start;
  text-align: left;
  color: var(--text-primary);

  &:hover:not(:disabled) {
    color: var(--accent-on-surface);
  }
}
</style>
