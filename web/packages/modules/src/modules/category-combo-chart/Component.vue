<script setup lang="ts">
/** @fileoverview 使用通用图表宿主绘制可编辑类目组合图。 */
import { ref, computed } from 'vue'
import { readNumber } from '../../shared/config'
import type { ModuleComponentProps } from '@dt/contracts'
import { readCssVar } from '../../shared/chart/theme'
import { useEChart } from '../../shared/chart/useEChart'
import { categoryOption } from './options'
const props = defineProps<ModuleComponentProps>()
const filter = computed(() => {
  const v = Math.min(2, Math.max(0, readNumber(props.config.softness, 0)))
  return v > 0 ? `blur(${v}px)` : undefined
})
const host = ref<HTMLElement | null>(null)
useEChart({
  rootRef: host,
  chartRef: host,
  build: () =>
    categoryOption(props.config, (name) => readCssVar(host.value, name)),
  watchConfig: () => props.config,
  watchValues: () => props.values,
})
</script>
<template>
  <div
    ref="host"
    :style="{ filter }"
    class="category-chart"
    role="img"
    aria-label="类目组合图"
  />
</template>
<style scoped>
.category-chart {
  width: 100%;
  height: 100%;
}
</style>
