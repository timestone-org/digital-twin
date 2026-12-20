<script setup lang="ts">
/** @fileoverview 节点角标编辑表单，用于配置角标文字、形状与背景色。 */
import { TWIN_2D_BADGE_SHAPES } from '@dt/twin2d'
import type { Twin2dBadgeShape, Twin2dNode } from '@dt/twin2d'
import { DtInput, DtSelect } from '@dt/ui'

import { enumOptions } from '../../scripts/inspectorFields'
import ColorField from '../fields/ColorField.vue'

/** 角标字段局部更新补丁。 */
type BadgePatch = Partial<
  Pick<Twin2dNode, 'badge' | 'badgeColor' | 'badgeShape'>
>

const props = defineProps<{
  /** 角标显示文字。 */
  badge: string
  /** 角标背景色。 */
  badgeColor: string
  /** 角标形状。 */
  badgeShape: Twin2dBadgeShape
}>()

const emit = defineEmits<{
  /** 提交角标字段更新与可选合并键。 */
  update: [BadgePatch, string | null]
  /** 结束当前连续输入合并段。 */
  blur: []
}>()

// 角标形状显示文案
const SHAPE_LABELS: Readonly<Record<Twin2dBadgeShape, string>> = {
  round: '药丸',
  square: '方角',
  diamond: '菱形',
}

// 角标形状下拉选项
const SHAPE_OPTIONS = enumOptions(TWIN_2D_BADGE_SHAPES, SHAPE_LABELS)

/**
 * 切换角标形状。
 * @param value 目标角标形状
 */
function setShape(value: string): void {
  const badgeShape = TWIN_2D_BADGE_SHAPES.find((item) => item === value)
  if (badgeShape === undefined || badgeShape === props.badgeShape) return
  emit('update', { badgeShape }, null)
}
</script>

<template>
  <div class="flex flex-col gap-1.5" @focusout="emit('blur')">
    <DtInput
      :model-value="badge"
      label="角标"
      placeholder="留空 = 不画角标"
      hint="仅在填写文字后显示。形状和背景色只影响外观。"
      size="sm"
      data-test="node-badge"
      @update:model-value="emit('update', { badge: $event }, 'badge')"
    />
    <DtSelect
      :model-value="badgeShape"
      :options="SHAPE_OPTIONS"
      label="角标形状"
      size="sm"
      data-test="node-badge-shape"
      @update:model-value="setShape"
    />
    <ColorField
      :model-value="badgeColor"
      label="角标底色"
      hint="留空 = 用节点的强调色"
      @update:model-value="emit('update', { badgeColor: $event }, 'badgeColor')"
    />
  </div>
</template>
