<script setup lang="ts">
/** @fileoverview 缩略图与放大图共用的无状态 SVG 绘图区。 */
import { DtSelect } from '@dt/ui'
import { computed, ref } from 'vue'

import {
  barPlot,
  boxPlot,
  histogramPlot,
  keyed,
  scatterPlot,
} from '../scripts/observationGeometry'
import { HEAT_PAGE_SIZE, heatPlot, timePlot } from '../scripts/observationGrids'
import type { Plot } from '../scripts/observationModel'

const props = defineProps<{ plot: Plot; expanded: boolean; title: string }>()
const horizontal = ref('0'),
  vertical = ref('0')
const pages = computed(() => {
  const p = props.plot
  if (!props.expanded || p.type !== 'heat' || p.labels.length <= HEAT_PAGE_SIZE)
    return []
  return p.labels.flatMap((first, i) => {
    if (i % HEAT_PAGE_SIZE !== 0) return []
    const last = Math.min(i + HEAT_PAGE_SIZE, p.labels.length)
    return [
      {
        value: String(i),
        label: `${i + 1}–${last} · ${first} … ${p.labels[last - 1]}`,
      },
    ]
  })
})
const drawing = computed(() => {
  const p = props.plot
  switch (p.type) {
    case 'bars':
      return barPlot(p.bars, props.expanded)
    case 'pairs':
      return scatterPlot(p.points, p.unit)
    case 'histogram':
      return histogramPlot(p.bins)
    case 'heat':
      return heatPlot(p, Number(horizontal.value), Number(vertical.value))
    case 'series':
      return timePlot(p)
    default:
      return boxPlot(p.boxes, props.expanded)
  }
})
const marks = computed(() => keyed(drawing.value.marks))
</script>
<template>
  <div v-if="pages.length" class="heat-pages">
    <DtSelect
      v-model="vertical"
      size="sm"
      label="纵轴字段组"
      :options="pages"
    />
    <DtSelect
      v-model="horizontal"
      size="sm"
      label="横轴字段组"
      :options="pages"
    />
  </div>
  <svg
    class="observation-plot"
    :class="{ 'is-expanded': props.expanded }"
    :viewBox="'0 0 320 ' + drawing.height"
    role="img"
    :aria-label="props.title"
  >
    <component
      :is="m.value.tag"
      v-for="m in marks"
      :key="m.key"
      v-bind="m.value.attrs"
    >
      <title v-if="m.value.title">{{ m.value.title }}</title>
      {{ m.value.label }}
    </component>
  </svg>
</template>
<style scoped lang="scss">
.heat-pages {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.5rem;
}
.observation-plot {
  display: block;
  width: 100%;
  max-height: 12rem;
  overflow: visible;
  &.is-expanded {
    max-height: none;
    max-width: 42rem;
    margin-inline: auto;
  }
  text {
    fill: var(--text-primary);
    font-size: 9px;
    font-family: var(--font-sans);
  }
  .axis,
  .range,
  .median,
  .guide,
  .grid {
    stroke: var(--text-secondary);
    stroke-width: 1;
  }
  .median {
    stroke: var(--text-primary);
    stroke-width: 2;
  }
  .guide {
    stroke-dasharray: 4 3;
  }
  .grid {
    stroke: var(--border-default);
  }
  .fill,
  .point {
    fill: var(--accent-primary);
  }
  .point {
    stroke: var(--surface-raised);
    stroke-width: 0.5;
  }
  .box {
    fill: var(--surface-sunken);
    stroke: var(--accent-primary);
  }
  .negative,
  .second-point {
    fill: var(--state-warning);
  }
  .surface {
    fill: var(--surface-base);
    stroke: var(--border-default);
  }
  .track {
    fill: var(--border-default);
  }
  .trace,
  .second-trace {
    fill: none;
    stroke: var(--accent-primary);
    stroke-width: 1.4;
  }
  .second-trace {
    stroke: var(--state-warning);
    stroke-dasharray: 4 2;
  }
}
</style>
