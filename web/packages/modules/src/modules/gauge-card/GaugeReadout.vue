<script lang="ts">
/**
 * @fileoverview 仪表读数展示组件，渲染标签、主读数、单位、完成率及状态提示。
 */
</script>

<script setup lang="ts">
import { computed } from 'vue'

import { GAUGE_STATE_CLASS, type GaugeView } from './gauges'

const props = defineProps<{ view: GaugeView }>()

const labelClasses = computed(() => [
  'gc-label',
  { 'gc-label--hit': props.view.labelIsHit },
])

const valueClasses = computed(() => [
  'gc-value',
  GAUGE_STATE_CLASS[props.view.state],
  { 'gc-value--blink': props.view.blink },
])

/** 缺失读数原因提示；正常状态不显示提示。 */
const valueTitle = computed(() =>
  props.view.reason === '' ? undefined : props.view.reason,
)
</script>

<template>
  <span class="gc-readout">
    <span v-if="view.label !== ''" :class="labelClasses">{{ view.label }}</span>
    <span v-if="view.text !== ''" class="gc-read">
      <span :class="valueClasses" :title="valueTitle">{{ view.text }}</span>
      <i v-if="view.unit !== ''" class="gc-unit">{{ view.unit }}</i>
      <i v-if="view.percentText !== ''" class="gc-percent">{{
        view.percentText
      }}</i>
    </span>
  </span>
</template>

<style scoped lang="scss">
@use './variants';
</style>
