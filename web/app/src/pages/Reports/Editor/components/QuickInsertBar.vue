<script setup lang="ts">
/** @fileoverview 报告正文上方的快捷业务插入栏，一键插入图表、表格、指标、分页符与目录。 */
import { computed } from 'vue'
import { DtButton, DtTag } from '@dt/ui'
import type { ReportPage } from '@dt/contracts'
import type { NodeKind } from '../scripts/nodeForm'

const props = defineProps<{
  page: ReportPage
  disabled: boolean
}>()

const emit = defineEmits<{
  insertNode: [kind: NodeKind]
  insertPageBreak: []
  insertToc: []
  openPage: []
}>()

const paperBadge = computed(() => {
  const size = props.page.size ?? 'A4'
  const orient = props.page.orientation === 'landscape' ? '横向' : '纵向'
  return `${size} ${orient}`
})
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-1 rounded border border-border-subtle bg-surface-panel px-2 py-1"
    role="toolbar"
    aria-label="报告快捷插入栏"
  >
    <span
      class="mr-0.5 hidden text-xs font-medium text-text-secondary 2xl:inline"
    >
      快捷插入：
    </span>
    <DtButton
      size="xs"
      variant="ghost"
      icon="chart-line"
      :disabled="disabled"
      @click="emit('insertNode', 'line')"
    >
      折线图
    </DtButton>
    <DtButton
      size="xs"
      variant="ghost"
      icon="chart-column"
      :disabled="disabled"
      @click="emit('insertNode', 'bar')"
    >
      柱状图
    </DtButton>
    <DtButton
      size="xs"
      variant="ghost"
      icon="chart-pie"
      :disabled="disabled"
      @click="emit('insertNode', 'pie')"
    >
      饼图
    </DtButton>
    <DtButton
      size="xs"
      variant="ghost"
      icon="table"
      :disabled="disabled"
      @click="emit('insertNode', 'dsTable')"
    >
      表格
    </DtButton>
    <DtButton
      size="xs"
      variant="ghost"
      icon="activity"
      :disabled="disabled"
      @click="emit('insertNode', 'metricRef')"
    >
      指标
    </DtButton>
    <DtButton
      size="xs"
      variant="ghost"
      icon="list-checks"
      :disabled="disabled"
      @click="emit('insertNode', 'condText')"
    >
      条件
    </DtButton>
    <span class="mx-0.5 h-3.5 w-px bg-border-subtle" aria-hidden="true" />
    <DtButton
      size="xs"
      variant="ghost"
      icon="minus"
      :disabled="disabled"
      @click="emit('insertPageBreak')"
    >
      分页符
    </DtButton>
    <DtButton
      size="xs"
      variant="ghost"
      icon="layout-template"
      :disabled="disabled"
      @click="emit('insertToc')"
    >
      目录
    </DtButton>
    <div class="ml-auto flex items-center gap-1">
      <DtTag size="sm" intent="neutral">{{ paperBadge }}</DtTag>
      <DtButton
        size="xs"
        variant="outline"
        icon="settings"
        :disabled="disabled"
        @click="emit('openPage')"
      >
        版式
      </DtButton>
    </div>
  </div>
</template>
