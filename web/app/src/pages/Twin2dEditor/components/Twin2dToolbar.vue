<script setup lang="ts">
/**
 * @fileoverview 2D 孪生编辑器的顶栏动作：撤销重做、适应画布、尺寸对齐、诊断计数与保存。
 * 挂在 `AppShell` 的 actions 插槽里，使用 DtToolbar 按宽度自动收纳低优项。
 */
import type { DtToolbarItem } from '@dt/contracts'
import { DtButton, DtIconButton, DtToolbar } from '@dt/ui'
import { computed } from 'vue'

import EditorSaveStatus from '@/features/dashboard/EditorSaveStatus.vue'

const props = defineProps<{
  isDirty: boolean
  isSaving: boolean
  canUndo: boolean
  canRedo: boolean
  issueCount: number
  /**
   * 当前上屏的倍率读数；空串 = 还不知道这块在大屏上占多大，那一档整个不摆。
   * ⚠ 只收算好的一句话，不收尺寸自己算：倍率的算法归 `stageFit` 一份。
   */
  parityText: string
  /** 已经是 1:1；对齐那一下没有可做的事。 */
  parityExact: boolean
  /** 画布已经贴着内容裁好了；裁那一下没有可做的事。 */
  cropExact: boolean
  /** 按格子对齐会把内容裁到画布外；这一枚因此按不动。 */
  alignCrops: boolean
  maxWidth?: number | undefined
}>()

const emit = defineEmits<{
  save: []
  undo: []
  redo: []
  fit: []
  alignCell: []
  cropToContent: []
  toggleIssues: []
}>()

const hasIssues = computed(() => props.issueCount > 0)
const hasCell = computed(() => props.parityText !== '')

/** 裁那一下会做什么；它改的是画布尺寸与全图位置，不是视口缩放。 */
const cropTitle = computed(() =>
  props.cropExact
    ? '画布已经贴着内容，四周没有多余的空白'
    : '把画布裁到内容那么大，去掉四周的白边（不改图上任何一件的相对位置）',
)

/** 对齐那一下会做什么，写在悬浮提示里——它改的是画布尺寸，不是视口缩放。 */
const alignTitle = computed(() => {
  if (props.alignCrops) {
    return '当前图形超出大屏模块的尺寸，缩小画布将裁剪部分节点。请先缩小图形范围或增大模块尺寸。'
  }
  return props.parityExact
    ? '画布已经按大屏格子配好，编辑的一像素就是大屏上的一像素'
    : `把画布尺寸设成 1:1 的设计尺寸（当前${props.parityText}）`
})

const toolbarItems = computed<DtToolbarItem[]>(() => [
  ...(hasCell.value
    ? [
        {
          id: 'alignCell',
          label: props.parityExact ? '1:1 已与大屏一致' : props.parityText,
          description: alignTitle.value,
          icon: 'ruler',
          priority: 2,
          group: '画布尺寸',
          disabled: props.parityExact || props.alignCrops,
          attention: props.parityExact ? undefined : 'warning',
          minWidth: props.parityExact ? 60 : 108,
        } satisfies DtToolbarItem,
      ]
    : []),
  {
    id: 'cropContent',
    label: '画布裁到内容',
    description: cropTitle.value,
    icon: 'focus',
    priority: 3,
    group: '画布尺寸',
    disabled: props.cropExact,
    minWidth: 32,
  },
  {
    id: 'issues',
    label: `配置问题（${props.issueCount}）`,
    icon: hasIssues.value ? 'alert-circle' : 'check',
    priority: 1,
    group: '诊断',
    pinned: hasIssues.value,
    attention: hasIssues.value ? 'danger' : undefined,
    minWidth: 56,
  },
])

function onOverflowSelect(item: DtToolbarItem): void {
  if (item.id === 'alignCell') emit('alignCell')
  else if (item.id === 'cropContent') emit('cropToContent')
  else if (item.id === 'issues') emit('toggleIssues')
}
</script>

<template>
  <DtToolbar
    label="2D 孪生编辑器工具条"
    more-label="更多 2D 孪生工具"
    :items="toolbarItems"
    :max-width="maxWidth"
    @select="onOverflowSelect"
  >
    <template #start>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="undo"
        label="撤销"
        tooltip="撤销"
        data-test="undo"
        :disabled="!canUndo"
        @click="emit('undo')"
      />
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="redo"
        label="重做"
        tooltip="重做"
        data-test="redo"
        :disabled="!canRedo"
        @click="emit('redo')"
      />
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="maximize"
        label="适应画布"
        tooltip="适应画布"
        data-test="fit"
        @click="emit('fit')"
      />
    </template>

    <template #item-alignCell>
      <DtButton
        size="sm"
        :variant="parityExact ? 'ghost' : 'soft'"
        :intent="parityExact ? 'neutral' : 'warning'"
        icon="ruler"
        :aria-label="alignTitle"
        :title="alignTitle"
        data-test="align-cell"
        :disabled="parityExact || alignCrops"
        @click="emit('alignCell')"
      >
        {{ parityExact ? '1:1' : parityText }}
      </DtButton>
    </template>

    <template #item-cropContent>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        icon="focus"
        label="画布裁到内容"
        :tooltip="cropTitle"
        data-test="crop-content"
        :disabled="cropExact"
        @click="emit('cropToContent')"
      />
    </template>

    <template #item-issues>
      <DtButton
        size="sm"
        :variant="hasIssues ? 'soft' : 'ghost'"
        :intent="hasIssues ? 'danger' : 'neutral'"
        :icon="hasIssues ? 'alert-circle' : 'check'"
        :aria-label="`配置问题 ${issueCount} 条`"
        :title="`配置问题 ${issueCount} 条`"
        data-test="issues"
        @click="emit('toggleIssues')"
      >
        {{ issueCount }}
      </DtButton>
    </template>

    <template #end>
      <EditorSaveStatus :is-dirty="isDirty" />
      <DtIconButton
        size="sm"
        data-test="save"
        :loading="isSaving"
        :disabled="!isDirty"
        variant="solid"
        intent="primary"
        icon="save"
        label="保存"
        @click="emit('save')"
      />
    </template>
  </DtToolbar>
</template>
