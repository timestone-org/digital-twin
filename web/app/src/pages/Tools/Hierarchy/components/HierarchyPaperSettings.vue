<script setup lang="ts">
/** @fileoverview 项目名称、图纸幅宽预设与自定义幅宽。 */
import { computed, ref, watch } from 'vue'
import { DtIcon, DtInput, DtNotice, DtNumberInput, DtSelect } from '@dt/ui'
import type { HierarchyEditor } from '../scripts/useHierarchyDocument'

const props = defineProps<{ editor: HierarchyEditor; readonly: boolean }>()

const document = computed(() => props.editor.document.value)

// 常用图纸幅宽预设选项
const widths = [
  { value: '756', label: '窄幅 · 756 px' },
  { value: '1122', label: 'A3 横向 · 1122 px' },
  { value: '1516', label: '标准幅宽 · 1516 px' },
  { value: '2245', label: '宽幅 · 2245 px' },
  { value: '3200', label: '超宽幅 · 3200 px' },
]

const preset = computed(() => {
  const width = String(document.value?.paper.width)
  return widths.some((option) => option.value === width) ? width : ''
})

/**
 * 更新图纸宽度并限制在有效范围内。
 * @param width 目标图纸宽度
 */
function paper(width: number | undefined) {
  const value = document.value
  if (width !== undefined && Number.isFinite(width) && value)
    props.editor.commit({
      ...value,
      paper: { width: Math.max(360, Math.min(12000, Math.round(width))) },
    })
}

const titleDraft = ref(document.value?.title ?? '')

watch(
  () => document.value?.title,
  (next) => {
    if (next !== undefined && titleDraft.value.trim() !== next)
      titleDraft.value = next
  },
)

/**
 * 更新项目名称输入草稿并在有效变更时同步到文档。
 * @param value 输入的项目名称
 */
function title(value: string) {
  titleDraft.value = value
  const current = document.value,
    next = value.trim()
  if (current && next && next !== current.title)
    props.editor.commit({ ...current, title: next })
}
</script>

<template>
  <div v-if="document" class="flex flex-col gap-4">
    <section class="flex flex-col gap-2.5">
      <h4 class="inspector-heading">基本信息</h4>
      <DtInput
        :model-value="titleDraft"
        size="sm"
        label="项目名称"
        required
        placeholder="例如：蒸汽计量系统"
        :error="titleDraft.trim() ? '' : '请填写项目名称后保存'"
        :disabled="readonly"
        :maxlength="80"
        @update:model-value="title"
      />
    </section>

    <section class="flex flex-col gap-2.5">
      <h4 class="inspector-heading">图纸幅宽</h4>
      <div class="paper-summary">
        <span class="paper-summary__icon" aria-hidden="true">
          <DtIcon name="ruler" :size="16" />
        </span>
        <div class="min-w-0 flex-1">
          <strong
            class="block font-mono text-sm font-semibold tabular-nums text-text-title"
          >
            {{ document.paper.width }} px
          </strong>
          <span class="block text-xs text-text-disabled">
            图纸宽度 · 高度自动延伸
          </span>
        </div>
      </div>

      <DtSelect
        :model-value="preset"
        size="sm"
        :options="widths"
        label="常用图纸宽度"
        :display="{ placeholder: '自定义宽度' }"
        :disabled="readonly"
        @update:model-value="paper(Number($event))"
      />

      <DtNumberInput
        :model-value="document.paper.width"
        size="sm"
        label="图纸宽度"
        unit="px"
        :range="{ min: 360, max: 12000, step: 1 }"
        :disabled="readonly"
        @update:model-value="paper"
      />
    </section>

    <DtNotice intent="info" icon="alert-circle">
      层级按上下游关系自动计算，宽度不足时自动折行；画布位置与缩放不影响标准图。调整后点击“生成层级图”查看效果，导出始终采用当前配置。
    </DtNotice>
  </div>
</template>

<style scoped lang="scss">
.inspector-heading {
  margin: 0;
  font-size: var(--font-size-caption);
  font-weight: 600;
  letter-spacing: 0.06em;
  color: var(--text-secondary);
}

.paper-summary {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);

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
</style>
