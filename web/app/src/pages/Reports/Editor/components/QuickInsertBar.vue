<script setup lang="ts">
/** @fileoverview 报告正文上方的快捷业务插入栏，宽栏平铺、窄栏自动将低频插入项收进更多浮层。 */
import type { DtToolbarItem, ReportPage } from '@dt/contracts'
import { DtButton, DtTag, DtToolbar } from '@dt/ui'
import { computed } from 'vue'
import type { NodeKind } from '../scripts/nodeForm'

const props = defineProps<{
  page: ReportPage
  disabled: boolean
  maxWidth?: number | undefined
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

/** 快捷插入项定义。 */
interface QuickNodeDef {
  id: NodeKind
  label: string
  icon: string
  priority: number
  minWidth: number
}

// 快捷插入项清单
const NODE_ITEMS: readonly QuickNodeDef[] = [
  {
    id: 'line',
    label: '折线图',
    icon: 'chart-line',
    priority: 1,
    minWidth: 68,
  },
  {
    id: 'bar',
    label: '柱状图',
    icon: 'chart-column',
    priority: 1,
    minWidth: 68,
  },
  { id: 'pie', label: '饼图', icon: 'chart-pie', priority: 2, minWidth: 56 },
  { id: 'dsTable', label: '表格', icon: 'table', priority: 1, minWidth: 56 },
  {
    id: 'metricRef',
    label: '指标',
    icon: 'activity',
    priority: 1,
    minWidth: 56,
  },
  {
    id: 'condText',
    label: '条件',
    icon: 'list-checks',
    priority: 2,
    minWidth: 56,
  },
]

const toolbarItems = computed<DtToolbarItem[]>(() => [
  ...NODE_ITEMS.map((entry): DtToolbarItem => ({
    id: entry.id,
    label: entry.label,
    icon: entry.icon,
    priority: entry.priority,
    group: '业务内容',
    disabled: props.disabled,
    minWidth: entry.minWidth,
  })),
  {
    id: 'pageBreak',
    label: '分页符',
    icon: 'minus',
    priority: 3,
    group: '文档结构',
    disabled: props.disabled,
    minWidth: 68,
  },
  {
    id: 'toc',
    label: '目录',
    icon: 'layout-template',
    priority: 3,
    group: '文档结构',
    disabled: props.disabled,
    minWidth: 56,
  },
])

/** 判断工具栏项标识是否为业务节点类型。 @param value 工具栏项标识 */
function isNodeKind(value: string): value is NodeKind {
  return NODE_ITEMS.some((entry) => entry.id === value)
}

/** 处理溢出菜单中的快捷插入项选择。 @param item 被选中的工具栏项 */
function onOverflowSelect(item: DtToolbarItem): void {
  if (item.id === 'pageBreak') emit('insertPageBreak')
  else if (item.id === 'toc') emit('insertToc')
  else if (isNodeKind(item.id)) emit('insertNode', item.id)
}
</script>

<template>
  <div class="rounded border border-border-subtle bg-surface-panel px-2 py-1">
    <DtToolbar
      label="报告快捷插入栏"
      more-label="更多插入项"
      align="between"
      :items="toolbarItems"
      :max-width="maxWidth"
      @select="onOverflowSelect"
    >
      <template #item-line>
        <DtButton
          size="xs"
          variant="ghost"
          icon="chart-line"
          :disabled="disabled"
          @click="emit('insertNode', 'line')"
        >
          折线图
        </DtButton>
      </template>
      <template #item-bar>
        <DtButton
          size="xs"
          variant="ghost"
          icon="chart-column"
          :disabled="disabled"
          @click="emit('insertNode', 'bar')"
        >
          柱状图
        </DtButton>
      </template>
      <template #item-pie>
        <DtButton
          size="xs"
          variant="ghost"
          icon="chart-pie"
          :disabled="disabled"
          @click="emit('insertNode', 'pie')"
        >
          饼图
        </DtButton>
      </template>
      <template #item-dsTable>
        <DtButton
          size="xs"
          variant="ghost"
          icon="table"
          :disabled="disabled"
          @click="emit('insertNode', 'dsTable')"
        >
          表格
        </DtButton>
      </template>
      <template #item-metricRef>
        <DtButton
          size="xs"
          variant="ghost"
          icon="activity"
          :disabled="disabled"
          @click="emit('insertNode', 'metricRef')"
        >
          指标
        </DtButton>
      </template>
      <template #item-condText>
        <DtButton
          size="xs"
          variant="ghost"
          icon="list-checks"
          :disabled="disabled"
          @click="emit('insertNode', 'condText')"
        >
          条件
        </DtButton>
      </template>
      <template #item-pageBreak>
        <DtButton
          size="xs"
          variant="ghost"
          icon="minus"
          :disabled="disabled"
          @click="emit('insertPageBreak')"
        >
          分页符
        </DtButton>
      </template>
      <template #item-toc>
        <DtButton
          size="xs"
          variant="ghost"
          icon="layout-template"
          :disabled="disabled"
          @click="emit('insertToc')"
        >
          目录
        </DtButton>
      </template>

      <template #end>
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
      </template>
    </DtToolbar>
  </div>
</template>
