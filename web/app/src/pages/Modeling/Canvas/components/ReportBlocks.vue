<script setup lang="ts">
/**
 * @fileoverview 评估报告块分区渲染容器，按分区与块类型分发内容、公式及摘要截断提示。
 */
import { DtSkeleton } from '@dt/ui'
import type { Component } from 'vue'
import { computed } from 'vue'

import type { BlockKind, ReportBlock } from '../scripts/reportBlocks'
import { isBlockKind } from '../scripts/reportBlocks'
import type { FormulaSpec } from '../scripts/formulaCatalog'
import type { ReportZone } from '../scripts/zones'
import {
  CHART_ZONE,
  FORMULA_ZONE,
  ZONE_ORDER,
  ZONE_TITLES,
  groupByZone,
  withZone,
} from '../scripts/zones'

import AxisBlock from './AxisBlock.vue'
import BinsBlock from './BinsBlock.vue'
import BreakdownBlock from './BreakdownBlock.vue'
import CellsBlock from './CellsBlock.vue'
import ColumnsBlock from './ColumnsBlock.vue'
import FitsBlock from './FitsBlock.vue'
import FormulaBlock from './FormulaBlock.vue'
import RowsBlock from './RowsBlock.vue'
import StructureBlock from './StructureBlock.vue'
import TruncationNotice from './TruncationNotice.vue'
import UnknownBlock from './UnknownBlock.vue'

const props = withDefaults(
  defineProps<{
    blocks?: readonly ReportBlock[] | undefined
    zones?: readonly ReportZone[] | undefined
    pending?: boolean | undefined
    dropped?: readonly string[] | undefined
    note?: string | undefined
    formulas?: readonly FormulaSpec[] | undefined
    isUntitled?: boolean | undefined
  }>(),
  {
    blocks: () => [],
    zones: () => ZONE_ORDER,
    pending: false,
    dropped: () => [],
    note: '',
    formulas: () => [],
    isUntitled: false,
  },
)

// 报告块类型与渲染组件映射
const BLOCK_VIEWS: Record<BlockKind, Component> = {
  rows: RowsBlock,
  columns: ColumnsBlock,
  cells: CellsBlock,
  fits: FitsBlock,
  bins: BinsBlock,
  axis: AxisBlock,
  breakdown: BreakdownBlock,
  structure: StructureBlock,
}

// 各分区的加载占位高度配置
const HOLDS: readonly { zone: ReportZone; height: string }[] = [
  { zone: 'step', height: '3rem' },
  { zone: 'stats', height: '6rem' },
  { zone: 'charts', height: '14rem' },
]

const LEAD_LANE = 'lead' // 主体图表排布通道
const AUX_LANE = 'aux' // 辅助图表排布通道
const FLAT_LANE = 'flat' // 常规单列排布通道

/** 分区内的图表排布通道定义。 */
interface Lane {
  key: string
  blocks: ReportBlock[]
}

const hasFormulas = computed(
  () => props.formulas.length > 0 && props.zones.includes(FORMULA_ZONE),
)

const groups = computed(() => {
  const found = groupByZone(props.blocks, props.zones)
  return hasFormulas.value ? withZone(found, FORMULA_ZONE) : found
})

const holds = computed(() =>
  HOLDS.filter((hold) => props.zones.includes(hold.zone)),
)

/**
 * 将指定分区内的报告块划分为展示通道。
 * @param zone 目标分区标识
 * @param blocks 分区内的报告块列表
 */
function lanesOf(zone: ReportZone, blocks: readonly ReportBlock[]): Lane[] {
  if (zone !== CHART_ZONE) return [{ key: FLAT_LANE, blocks: [...blocks] }]
  const lanes: Lane[] = [
    { key: LEAD_LANE, blocks: blocks.filter((one) => one.isPrimary === true) },
    { key: AUX_LANE, blocks: blocks.filter((one) => one.isPrimary !== true) },
  ]
  return lanes.filter((lane) => lane.blocks.length > 0)
}

/**
 * 根据报告块类型获取对应的渲染组件。
 * @param kind 报告块类型标识
 */
function viewOf(kind: string): Component {
  return isBlockKind(kind) ? BLOCK_VIEWS[kind] : UnknownBlock
}

/**
 * 生成报告块在当前列表中的稳定唯一键。
 * @param block 报告块数据
 */
function keyOf(block: ReportBlock): string {
  return `${block.zone}:${block.kind}:${block.title}`
}

const hasTrace = computed(() => props.dropped.length > 0 || props.note !== '')

const hasBody = computed(() => groups.value.length > 0 || hasTrace.value)

/**
 * 获取指定分区需要展示的公式列表。
 * @param zone 目标分区标识
 */
function formulasIn(zone: ReportZone): readonly FormulaSpec[] {
  return zone === FORMULA_ZONE && hasFormulas.value ? props.formulas : []
}
</script>

<template>
  <div v-if="props.pending" class="dt-ml-blocks" aria-busy="true">
    <div
      v-for="hold in holds"
      :key="hold.zone"
      class="dt-ml-blocks__hold"
      :style="{ height: hold.height }"
    >
      <DtSkeleton />
    </div>
  </div>
  <div v-else-if="hasBody" class="dt-ml-blocks">
    <section
      v-for="group in groups"
      :key="group.zone"
      class="dt-ml-blocks__zone"
      :data-zone="group.zone"
    >
      <h5 v-if="!props.isUntitled" class="dt-ml-blocks__title">
        {{ ZONE_TITLES[group.zone] }}
      </h5>
      <div
        v-for="lane in lanesOf(group.zone, group.blocks)"
        :key="lane.key"
        class="dt-ml-blocks__lane"
        :data-lane="lane.key"
      >
        <component
          :is="viewOf(block.kind)"
          v-for="block in lane.blocks"
          :key="keyOf(block)"
          :block="block"
        />
      </div>
      <FormulaBlock
        v-for="spec in formulasIn(group.zone)"
        :key="spec.id"
        :spec="spec"
      />
    </section>
    <div v-if="hasTrace" class="dt-ml-blocks__gone">
      <p class="dt-ml-blocks__gone-title">部分结果未随摘要保存</p>
      <TruncationNotice kind="budget" :dropped="props.dropped" />
      <p v-if="props.note !== ''" class="dt-ml-blocks__gone-note">
        {{ props.note }}
      </p>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-blocks {
  display: flex;
  flex-direction: column;
  gap: 1rem;

  &__hold :deep(.dt-skeleton) {
    height: 100%;
  }

  &__zone {
    display: flex;
    flex-direction: column;
    gap: 0.5rem;
  }

  &__lane {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }

  &__lane[data-lane='lead'] {
    --dt-ml-chart-max: min(44rem, 100%);
  }

  &__lane[data-lane='aux'] {
    --dt-ml-chart-max: 100%;

    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(44rem, 100%), 44rem));
    align-items: start;
  }

  &__title {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
    letter-spacing: 0.02em;
  }

  &__gone {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
    padding: 0.5rem;
    border: 1px dashed var(--border-subtle);
    border-radius: var(--radius-md);
  }

  &__gone-title {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    font-weight: 600;
  }

  &__gone-note {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
