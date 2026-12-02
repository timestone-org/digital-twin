<script setup lang="ts">
/** @fileoverview 源节点的观察图、放大视图与同源数值明细。 */
import type { ModelingNodeRun, ModelingObservation } from '@dt/contracts'
import { DtButton, DtIcon, DtModal, DtTable } from '@dt/ui'
import { computed, ref } from 'vue'

import { observationData } from '../scripts/observationData'
import { keyed } from '../scripts/observationGeometry'
import { OBSERVER_LABELS } from '../scripts/observerCatalog'
import ObservationPlot from './ObservationPlot.vue'

const props = defineProps<{
  observation: ModelingObservation
  detail: ModelingNodeRun | undefined
  sourceName: string
  statusText: string
  runLabel?: string | undefined
}>()
const expanded = ref(false)
const shares = ref(false)
const title = computed(() => OBSERVER_LABELS[props.observation.kind])
const ports: Readonly<Record<string, string>> = {
  test: '测试集',
  train: '训练集',
  frame: '数据表',
  scored: '测试打分',
  metrics: '指标',
}
const source = computed(
  () =>
    props.sourceName +
    ' / ' +
    (ports[props.observation.source_port] ?? props.observation.source_port),
)
const view = computed(() =>
  observationData(
    props.observation,
    props.detail,
    props.statusText,
    shares.value,
  ),
)
const rows = computed(() =>
  expanded.value
    ? keyed(view.value.rows).map((r) => ({ id: r.key, cells: r.value }))
    : [],
)
const columns = computed(() =>
  keyed(view.value.headers).map((h, position) => ({
    key: h.key,
    label: h.value,
    position,
    width: [
      '字段',
      '字段一',
      '字段二',
      '时间（UTC）',
      '真实类别 / 预测类别',
    ].includes(h.value)
      ? '13rem'
      : '7rem',
  })),
)
const tableWidth = computed(
  () =>
    Math.max(
      24,
      columns.value.reduce(
        (width, col) => width + Number.parseInt(col.width, 10),
        0,
      ),
    ) + 'rem',
)
function cellSlot(key: string): `cell-${string}` {
  return `cell-${key}`
}
</script>
<template>
  <figure class="observation-figure" data-testid="observation-figure">
    <figcaption>
      <strong><DtIcon name="chart-line" :size="15" />{{ title }}</strong
      ><span>{{ source }}</span>
    </figcaption>
    <ObservationPlot
      v-if="view.plot"
      :plot="view.plot"
      :expanded="false"
      :title="title"
    />
    <p role="status">{{ view.summary }}</p>
    <DtButton
      v-if="view.plot || view.rows.length"
      data-testid="observation-expand"
      size="xs"
      variant="ghost"
      @pointerdown.stop
      @dblclick.stop
      @click.stop="expanded = true"
      >放大与明细</DtButton
    >
  </figure>
  <DtModal v-model="expanded" :title="title" width="min(56rem, 90vw)">
    <div
      v-if="expanded"
      class="observation-figure__detail"
      @pointerdown.stop
      @dblclick.stop
    >
      <p>
        {{ source
        }}<span v-if="props.runLabel"> · 运行 {{ props.runLabel }}</span>
      </p>
      <DtButton
        v-if="props.observation.kind === 'confusion_matrix' && view.plot"
        size="sm"
        variant="ghost"
        :aria-pressed="shares"
        @click="shares = !shares"
        >{{ shares ? '切换为样本计数' : '切换为行内占比' }}</DtButton
      >
      <ObservationPlot
        v-if="view.plot"
        :plot="view.plot"
        expanded
        :title="title"
      />
      <p>{{ view.summary }}</p>
    </div>
    <DtTable
      v-if="rows.length"
      class="observation-figure__table"
      caption="绘图数值明细"
      :rows="rows"
      :columns="columns"
      :min-width="tableWidth"
      fixed-layout
      @pointerdown.stop
      @dblclick.stop
    >
      <template
        v-for="col in columns"
        :key="col.key"
        #[cellSlot(col.key)]="{ row }"
      >
        <span
          class="observation-figure__cell"
          :title="String(row.cells[col.position] ?? '无定义')"
          >{{ row.cells[col.position] ?? '无定义' }}</span
        ></template
      >
    </DtTable>
  </DtModal>
</template>
<style scoped lang="scss">
.observation-figure {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.4rem;
  padding: 0.65rem 0.75rem;
  margin: 0;
  min-width: 0;
  figcaption {
    min-width: 0;
    grid-template-columns: minmax(0, 1fr);
    display: grid;
    gap: 0.2rem;
  }
  figcaption strong {
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: var(--ctl-fs-md);
  }
  figcaption span,
  p {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    overflow-wrap: anywhere;
  }
  > button {
    justify-self: start;
  }
  &__cell {
    overflow-wrap: anywhere;
  }
  &__table {
    min-width: 0;
    margin-top: 0.65rem;
    :deep(.dt-table td) {
      vertical-align: top;
    }
    :deep(.dt-table th) {
      white-space: normal;
      overflow-wrap: anywhere;
    }
  }
  &__detail {
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    display: grid;
    gap: 0.65rem;
    color: var(--text-primary);
    p {
      margin: 0;
      overflow-wrap: anywhere;
    }
    button {
      justify-self: start;
    }
  }
}
</style>
