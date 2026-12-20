<script setup lang="ts">
/**
 * @fileoverview 多选对象的批量排布面板，提供六档对齐与水平、垂直两档等间距分布操作。
 */
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { DtIconButton } from '@dt/ui'
import type { IconName } from '@dt/ui'
import { computed } from 'vue'

import type { Twin2dPick } from '../scripts/editorSelection'
import { alignMarks, distributeMarks } from '../scripts/markOps'
import { alignNodes, distributeNodes } from '../scripts/nodeOps'
import type { Twin2dAlignEdge, Twin2dDistributeAxis } from '../scripts/nodeOps'
import { twin2dMergedNodeStyles } from '../scripts/styleOps'

/** 支持批量排布的实体类别。 */
type ArrangeKind = 'nodes' | 'marks'

const props = defineProps<{
  config: Twin2dConfig
  pick: Twin2dPick | null
}>()

const emit = defineEmits<{
  change: [config: Twin2dConfig]
}>()

const DISTRIBUTE_MIN = 3 // 等间距分布所需最少选中数

// 可排布实体类别显示名称
const KIND_LABELS: Readonly<Record<ArrangeKind, string>> = {
  nodes: '节点',
  marks: '标注',
}

// 六档对齐操作定义
const ALIGN_ACTIONS: readonly {
  edge: Twin2dAlignEdge
  label: string
  icon: IconName
}[] = [
  { edge: 'left', label: '左对齐', icon: 'align-left' },
  { edge: 'hcenter', label: '水平居中', icon: 'align-center-horizontal' },
  { edge: 'right', label: '右对齐', icon: 'align-right' },
  { edge: 'top', label: '顶对齐', icon: 'align-top' },
  { edge: 'vcenter', label: '垂直居中', icon: 'align-center-vertical' },
  { edge: 'bottom', label: '底对齐', icon: 'align-bottom' },
]

// 两档等间距分布操作定义
const DISTRIBUTE_ACTIONS: readonly {
  axis: Twin2dDistributeAxis
  label: string
  icon: IconName
}[] = [
  { axis: 'x', label: '水平等间距', icon: 'distribute-horizontal' },
  { axis: 'y', label: '垂直等间距', icon: 'distribute-vertical' },
]

const target = computed<{ kind: ArrangeKind; ids: readonly string[] } | null>(
  () => {
    const at = props.pick
    if (at === null || at.ids.length < 2) return null
    if (at.kind !== 'nodes' && at.kind !== 'marks') return null
    return { kind: at.kind, ids: at.ids }
  },
)

const countLabel = computed(() => {
  const at = target.value
  return at === null ? '' : `已选 ${at.ids.length} 个${KIND_LABELS[at.kind]}`
})

const canDistribute = computed(
  () => (target.value?.ids.length ?? 0) >= DISTRIBUTE_MIN,
)

const nodeStyles = computed<ReadonlyMap<string, Twin2dNodeStyle>>(
  () =>
    new Map(
      twin2dMergedNodeStyles(props.config.styles).map((style) => [
        style.id,
        style,
      ]),
    ),
)

/**
 * 在配置发生变化时向外提交新配置。
 * @param next 计算后的整份配置
 */
function commit(next: Twin2dConfig): void {
  if (next !== props.config) emit('change', next)
}

/**
 * 将当前选中对象按指定边对齐。
 * @param edge 对齐方向
 */
function align(edge: Twin2dAlignEdge): void {
  const at = target.value
  if (at === null) return
  commit(
    at.kind === 'nodes'
      ? alignNodes(props.config, at.ids, nodeStyles.value, edge)
      : alignMarks(props.config, at.ids, edge),
  )
}

/**
 * 将当前选中对象沿指定轴等间距分布。
 * @param axis 分布轴向
 */
function distribute(axis: Twin2dDistributeAxis): void {
  const at = target.value
  if (at === null) return
  commit(
    at.kind === 'nodes'
      ? distributeNodes(props.config, at.ids, nodeStyles.value, axis)
      : distributeMarks(props.config, at.ids, axis),
  )
}
</script>

<template>
  <section v-if="target !== null" data-test="arrange-panel">
    <p class="mb-2 text-xs text-text-primary" data-test="arrange-count">
      {{ countLabel }}
    </p>

    <h3 class="mb-1 text-2xs tracking-wide text-text-disabled">对齐</h3>
    <div class="mb-2 flex flex-wrap gap-1.5">
      <DtIconButton
        v-for="item in ALIGN_ACTIONS"
        :key="item.edge"
        size="sm"
        variant="outline"
        intent="neutral"
        :label="item.label"
        :tooltip="item.label"
        :data-test="`arrange-align-${item.edge}`"
        :icon="item.icon"
        @click="align(item.edge)"
      />
    </div>

    <h3 class="mb-1 text-2xs tracking-wide text-text-disabled">分布</h3>
    <div class="flex flex-wrap gap-1.5">
      <DtIconButton
        v-for="item in DISTRIBUTE_ACTIONS"
        :key="item.axis"
        size="sm"
        variant="outline"
        intent="neutral"
        :label="item.label"
        :tooltip="canDistribute ? item.label : `${item.label}：至少要选三个`"
        :disabled="!canDistribute"
        :data-test="`arrange-distribute-${item.axis}`"
        :icon="item.icon"
        @click="distribute(item.axis)"
      />
    </div>
  </section>
</template>
