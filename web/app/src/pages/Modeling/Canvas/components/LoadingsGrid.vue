<script setup lang="ts">
/** @fileoverview 载荷矩阵视图，按面积展示载荷绝对值并区分正负载荷。 */
import { computed } from 'vue'

import type { LoadingsView } from '../scripts/structureParts'

const props = defineProps<{ view: LoadingsView }>()

const units = computed(() => Number(props.view.viewBox.split(' ')[2]) || 1)
</script>

<template>
  <figure class="dt-ml-loadings">
    <svg
      :viewBox="props.view.viewBox"
      :style="{ '--dt-ml-loadings-units': units }"
      role="img"
      aria-label="载荷矩阵"
    >
      <g class="dt-ml-loadings__rows">
        <text
          v-for="one in props.view.rowLabels"
          :key="one.key"
          :x="one.x"
          :y="one.y"
        >
          {{ one.text }}
          <title>{{ one.full }}</title>
        </text>
      </g>
      <g class="dt-ml-loadings__cols">
        <text
          v-for="one in props.view.columnLabels"
          :key="one.key"
          :x="one.x"
          :y="one.y"
          :transform="`rotate(-45 ${one.x} ${one.y})`"
        >
          {{ one.text }}
          <title>{{ one.full }}</title>
        </text>
      </g>
      <g class="dt-ml-loadings__cells">
        <rect
          v-for="cell in props.view.cells"
          :key="cell.key"
          class="dt-ml-loadings__cell"
          :class="{ 'dt-ml-loadings__cell--negative': cell.isNegative }"
          :x="cell.left"
          :y="cell.top"
          :width="cell.size"
          :height="cell.size"
        >
          <title>{{ cell.hint }}</title>
        </rect>
      </g>
    </svg>
  </figure>
</template>

<style scoped lang="scss">
.dt-ml-loadings {
  max-width: var(--dt-ml-chart-max, 44rem);
  margin: 0;
  overflow-x: auto;

  svg {
    width: calc(var(--dt-ml-loadings-units, 360) * 44rem / 360);
  }

  text {
    fill: var(--text-disabled);
    font-size: 7px;
  }

  &__rows text {
    text-anchor: end;
  }

  &__cols text {
    text-anchor: start;
  }

  &__cell {
    fill: rgba(var(--accent-primary-rgb), 0.75);
    stroke: none;
  }

  &__cell--negative {
    fill: none;
    stroke: var(--text-secondary);
    stroke-width: 1;
  }
}
</style>
