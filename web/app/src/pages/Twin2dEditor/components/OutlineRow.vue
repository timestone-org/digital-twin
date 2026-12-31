<script setup lang="ts">
/**
 * @fileoverview 大纲列表通用行组件，展示图标、主副标题与徽标并响应选中点击。
 */
import { DtIcon } from '@dt/ui'
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    /** 主标题文本。 */
    title: string
    /** 副标题文本，为空时不渲染。 */
    note?: string
    /** 图标名称。 */
    icon: string
    /** 右侧徽标文本，为空时不渲染。 */
    badge?: string
    /** 当前行是否处于选中状态。 */
    selected?: boolean
    /** 副标题是否使用警告样式展示。 */
    warn?: boolean
  }>(),
  { note: '', badge: '', selected: false, warn: false },
)

const emit = defineEmits<{
  /** 点击行时触发选中事件。 */
  pick: [additive: boolean]
}>()

/** 拼接主副标题作为悬浮提示文本。 */
const hint = computed(() =>
  props.note === '' ? props.title : `${props.title} · ${props.note}`,
)

/**
 * 处理行点击事件并抛出是否增量多选。
 * @param event 鼠标点击事件
 */
function onClick(event: MouseEvent): void {
  emit('pick', event.ctrlKey || event.metaKey)
}
</script>

<template>
  <button
    type="button"
    class="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left text-2xs hover:bg-accent-primary/10"
    :class="
      selected
        ? 'bg-accent-primary/10 text-accent-on-surface'
        : 'text-text-secondary'
    "
    :aria-pressed="selected"
    :title="hint"
    @click="onClick"
  >
    <DtIcon
      :name="icon"
      :size="12"
      :class="selected ? 'text-accent-primary' : 'text-text-disabled'"
    />
    <span class="flex min-w-0 flex-1 flex-col leading-tight">
      <span class="truncate">{{ title }}</span>
      <span
        v-if="note !== ''"
        class="truncate text-3xs"
        :class="warn ? 'text-state-warning' : 'text-text-disabled'"
        data-test="row-note"
        >{{ note }}</span
      >
    </span>
    <span
      v-if="badge !== ''"
      class="shrink-0 rounded border border-border-subtle px-1 text-3xs text-text-disabled"
      data-test="row-badge"
      >{{ badge }}</span
    >
  </button>
</template>
