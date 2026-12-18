<script setup lang="ts">
/**
 * @fileoverview 节点样式工作台顶部栏：返回主画布、样式身份与来源标签、一键恢复内置、
 * 画布视图开关（轮廓/网格/棋盘底）及快捷键速查入口。
 */
import type { Twin2dNodeStyle } from '@dt/twin2d'
import { DtButton, DtTag } from '@dt/ui'

import { TWIN_2D_STYLE_ORIGIN_LABELS } from '../scripts/styleLibrary'
import type { Twin2dStyleOrigin } from '../scripts/styleOps'

defineProps<{
  nodeStyle: Twin2dNodeStyle | null
  origin: Twin2dStyleOrigin
  usedBy: number
  showOutline: boolean
  showGrid: boolean
  checkerboard: boolean
}>()

const emit = defineEmits<{
  close: []
  restore: []
  toggleOutline: []
  toggleGrid: []
  toggleChecker: []
  openHelp: []
}>()
</script>

<template>
  <header
    class="flex shrink-0 flex-wrap items-center gap-2 rounded border border-border-subtle bg-surface-panel px-3 py-1.5"
    data-test="style-studio-bar"
  >
    <DtButton
      size="sm"
      variant="outline"
      intent="neutral"
      icon="arrow-left"
      data-test="style-studio-close"
      @click="emit('close')"
    >
      返回 2D 画布
    </DtButton>

    <div v-if="nodeStyle !== null" class="flex min-w-0 items-center gap-2">
      <span
        class="truncate text-sm font-medium text-text-primary"
        data-test="style-studio-name"
      >
        {{ nodeStyle.name || nodeStyle.id }}
      </span>
      <span class="text-2xs text-text-disabled">{{ nodeStyle.id }}</span>
      <DtTag size="sm" :intent="origin === 'override' ? 'warning' : 'info'">
        {{ TWIN_2D_STYLE_ORIGIN_LABELS[origin] || '样式' }}
      </DtTag>
      <span class="text-2xs text-text-disabled"> {{ usedBy }} 个节点引用 </span>
      <DtButton
        v-if="origin === 'override'"
        size="xs"
        variant="soft"
        intent="neutral"
        icon="refresh-cw"
        data-test="style-studio-restore"
        @click="emit('restore')"
      >
        恢复内置
      </DtButton>
    </div>

    <div class="ml-auto flex items-center gap-1">
      <DtButton
        size="xs"
        :variant="showOutline ? 'soft' : 'ghost'"
        :intent="showOutline ? 'primary' : 'neutral'"
        icon="guides"
        title="切换轮廓与引脚叠加层（O）"
        data-test="studio-toggle-outline"
        @click="emit('toggleOutline')"
      >
        轮廓与引脚
      </DtButton>
      <DtButton
        size="xs"
        :variant="showGrid ? 'soft' : 'ghost'"
        :intent="showGrid ? 'primary' : 'neutral'"
        icon="layout-grid"
        title="切换背景网格（G）"
        data-test="studio-toggle-grid"
        @click="emit('toggleGrid')"
      >
        网格
      </DtButton>
      <DtButton
        size="xs"
        :variant="checkerboard ? 'soft' : 'ghost'"
        :intent="checkerboard ? 'primary' : 'neutral'"
        icon="sun"
        title="切换透明棋盘背景以便核对浅色/深色对比度"
        data-test="studio-toggle-checker"
        @click="emit('toggleChecker')"
      >
        棋盘底
      </DtButton>
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        icon="keyboard"
        aria-label="工作台快捷键"
        title="快捷键速查（?）"
        data-test="studio-shortcut-help-btn"
        @click="emit('openHelp')"
      />
    </div>
  </header>
</template>
