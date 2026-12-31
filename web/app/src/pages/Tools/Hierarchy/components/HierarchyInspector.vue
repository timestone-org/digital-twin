<script setup lang="ts">
/** @fileoverview 层级图配置分区、节点定位与待应用修改。 */
import { computed, ref, watch } from 'vue'
import {
  DtButton,
  DtCard,
  DtIcon,
  DtNotice,
  DtSegmented,
  DtSelect,
  DtTag,
} from '@dt/ui'
import type { HierarchyEditor } from '../scripts/useHierarchyDocument'
import HierarchyNodeProperties from './HierarchyNodeProperties.vue'
import HierarchyRelations from './HierarchyRelations.vue'
import HierarchyPaperSettings from './HierarchyPaperSettings.vue'

const props = withDefaults(
  defineProps<{ editor: HierarchyEditor; readonly: boolean; mode?: string }>(),
  { mode: 'edit' },
)

const emit = defineEmits<{ focus: [id: string]; apply: [] }>()

const section = ref('node')

// 配置面板顶部分区页签
const sections = [
  { value: 'node', label: '节点属性' },
  { value: 'relations', label: '上下游' },
  { value: 'paper', label: '图纸设置' },
]

const options = computed(() =>
  (props.editor.document.value?.nodes ?? []).map((node) => ({
    value: node.id,
    label: `${node.code} · ${node.name}`,
  })),
)

const selected = computed(() => props.editor.selectedIds.value[0] ?? '')
const draftCount = computed(() => Object.keys(props.editor.drafts.value).length)

watch(
  () => props.mode,
  (mode) => {
    if (mode === 'drawing') section.value = 'paper'
  },
  { immediate: true },
)

watch(selected, (id) => {
  if (id && section.value === 'paper') section.value = 'node'
})

watch(
  () => props.editor.edgeId.value,
  (id) => {
    if (id && props.mode !== 'drawing') section.value = 'relations'
  },
  { immediate: true },
)
</script>

<template>
  <DtCard
    padding="none"
    class="inspector flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    aria-label="层级图配置"
  >
    <div
      class="flex shrink-0 items-center justify-between gap-2 border-b border-border-subtle px-3 py-2.5"
    >
      <h2
        class="m-0 flex items-center gap-2 text-base font-semibold text-text-title"
      >
        <DtIcon name="settings" :size="16" class="text-accent-primary" />
        配置面板
      </h2>
      <DtTag size="sm" :intent="readonly ? 'neutral' : 'info'">
        {{ readonly ? '只读' : '编辑配置' }}
      </DtTag>
    </div>

    <div class="shrink-0 px-3 pb-2 pt-2.5">
      <DtSelect
        :model-value="selected"
        :options="options"
        label="查找节点"
        size="sm"
        :display="{ placeholder: '搜索编号或名称，定位节点', searchable: true }"
        @update:model-value="emit('focus', $event)"
      />
    </div>

    <DtSegmented
      v-model="section"
      :options="sections"
      size="sm"
      variant="tabs"
      block
      aria-label="配置分区"
      class="shrink-0 px-3"
    />

    <div class="min-h-0 flex-1 overflow-y-auto p-3">
      <HierarchyNodeProperties
        v-if="section === 'node'"
        :editor="editor"
        :readonly="readonly"
      />
      <HierarchyRelations
        v-else-if="section === 'relations'"
        :editor="editor"
        :readonly="readonly"
        @focus="emit('focus', $event)"
      />
      <HierarchyPaperSettings v-else :editor="editor" :readonly="readonly" />
    </div>

    <div v-if="draftCount && !readonly" class="draft-actions">
      <DtNotice intent="warning" icon="alert-triangle">
        {{ draftCount }} 个节点有待应用修改
      </DtNotice>
      <div class="flex items-center gap-2">
        <DtButton
          class="flex-1"
          size="sm"
          variant="solid"
          intent="primary"
          icon="check"
          @click="emit('apply')"
        >
          应用修改
        </DtButton>
        <DtButton
          size="sm"
          variant="ghost"
          intent="neutral"
          @click="editor.discardDrafts()"
        >
          放弃修改
        </DtButton>
      </div>
      <p class="m-0 text-xs text-text-disabled">
        应用后自动保存；保存和导出也会应用修改。
      </p>
    </div>
  </DtCard>
</template>

<style scoped lang="scss">
.draft-actions {
  display: flex;
  flex-shrink: 0;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--border-subtle);
  background: var(--surface-sunken);
}
</style>
