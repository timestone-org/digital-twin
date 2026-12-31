<script setup lang="ts">
/** @fileoverview 单节点属性编辑及多选、未选择状态。 */
import { computed } from 'vue'
import {
  DtEmpty,
  DtIcon,
  DtInput,
  DtNotice,
  DtNumberInput,
  DtTag,
  DtTextarea,
} from '@dt/ui'
import type { HierarchyEditor } from '../scripts/useHierarchyDocument'

const props = defineProps<{ editor: HierarchyEditor; readonly: boolean }>()

const node = computed(() => props.editor.editing.value)
const count = computed(() => props.editor.selectedIds.value.length)

const codeError = computed(() => {
  const current = node.value
  if (!current) return ''
  if (!current.code.trim()) return '请填写节点编号'
  const duplicate = props.editor.document.value?.nodes.some(
    (item) =>
      item.id !== current.id &&
      (props.editor.drafts.value[item.id]?.code ?? item.code).trim() ===
        current.code.trim(),
  )
  return duplicate ? '此编号已被其他节点使用' : ''
})

const nameError = computed(() =>
  node.value && !node.value.name.trim() ? '请填写节点名称' : '',
)
</script>

<template>
  <div v-if="count > 1" class="flex flex-col gap-3">
    <DtNotice intent="info" icon="layers">已选择 {{ count }} 个节点</DtNotice>
    <div
      class="flex flex-col gap-2 rounded-md border border-border-subtle bg-surface-sunken/50 p-3 text-xs leading-relaxed text-text-secondary"
    >
      <p class="m-0 text-text-primary">
        使用画布上方的对齐工具统一排列，或拖动任一选中节点整体移动。
      </p>
      <p class="m-0 text-text-disabled">
        单击一个节点可编辑它的编号、名称和参数。
      </p>
    </div>
  </div>

  <div v-else-if="node" class="flex flex-col gap-3.5">
    <div class="node-summary">
      <span class="node-summary__icon" aria-hidden="true">
        <DtIcon
          :name="node.kind === 'meter' ? 'gauge' : 'network'"
          :size="16"
        />
      </span>
      <div class="min-w-0 flex-1">
        <h3
          class="m-0 truncate text-sm font-semibold text-text-title"
          :title="node.code"
        >
          {{ node.code }}
        </h3>
        <div class="mt-1 flex flex-wrap items-center gap-1.5">
          <DtTag size="sm" :intent="node.kind === 'meter' ? 'info' : 'neutral'">
            {{ node.kind === 'meter' ? '计量节点' : '汇流点 · 不占逻辑层级' }}
          </DtTag>
        </div>
      </div>
    </div>

    <section class="flex flex-col gap-3">
      <h4 class="inspector-heading">基本属性</h4>
      <DtInput
        :model-value="node.code"
        size="sm"
        label="节点编号"
        required
        :error="codeError"
        hint="项目内唯一，用于图纸标识与查找"
        :maxlength="40"
        :disabled="readonly"
        @update:model-value="editor.patchDraft({ code: $event })"
      />
      <DtTextarea
        :model-value="node.name"
        size="sm"
        :rows="3"
        required
        hint="支持手动换行；标准图名称最多显示两行"
        label="节点名称"
        :error="nameError"
        :maxlength="100"
        :disabled="readonly"
        @update:model-value="editor.patchDraft({ name: $event })"
      />
      <DtInput
        v-if="node.kind === 'meter'"
        :model-value="node.parameter"
        size="sm"
        label="圆内下栏"
        placeholder="例如：1.0级"
        hint="显示在计量圆内的下半部分"
        :maxlength="40"
        :disabled="readonly"
        @update:model-value="editor.patchDraft({ parameter: $event })"
      />
      <DtNumberInput
        :model-value="node.order"
        size="sm"
        label="分支内顺序"
        hint="数值越小，同一分支内越靠前"
        :range="{ min: 0, max: 99999, step: 1 }"
        :disabled="readonly"
        @update:model-value="editor.patchDraft({ order: $event ?? 0 })"
      />
    </section>
  </div>

  <DtEmpty
    v-else
    icon="square-mouse-pointer"
    title="选择节点，开始配置"
    hint="点击画布中的节点，或在上方搜索定位。Shift 可多选节点。"
  />
</template>

<style scoped lang="scss">
.node-summary {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 10px 12px;
  background: var(--surface-sunken);
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);

  &__icon {
    display: grid;
    width: 30px;
    height: 30px;
    flex: none;
    place-items: center;
    border-radius: var(--radius-sm);
    background: rgba(var(--accent-primary-rgb), 0.12);
    color: var(--accent-on-surface);
  }
}

.inspector-heading {
  margin: 0;
  font-size: var(--font-size-caption);
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
}
</style>
