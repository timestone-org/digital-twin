<script setup lang="ts">
/** @fileoverview 操作按钮的矢量外框组件，随按钮尺寸与形状渲染描边和高光轮廓。 */
import { computed, useId } from 'vue'
import type { ButtonShape } from './options'

const props = defineProps<{ shape: ButtonShape; corner: number }>()
const id = useId()
const outline = computed(() => {
  const r = Math.min(16, props.corner)
  if (props.shape === 'pill')
    return 'M19 2H101A16 16 0 0 1 101 34H19A16 16 0 0 1 19 2Z'
  if (props.shape === 'cut' && r > 0) {
    const tip = 2 + r
    return `M${tip + 2} 2H${118 - tip}Q${120 - tip} 2 ${122 - tip} 5L116 16Q118 18 116 20L${122 - tip} 31Q${120 - tip} 34 ${118 - tip} 34H${tip + 2}Q${tip} 34 ${tip - 2} 31L4 20Q2 18 4 16L${tip - 2} 5Q${tip} 2 ${tip + 2} 2Z`
  }
  const corner = props.shape === 'sharp' ? 0 : r
  return `M${3 + corner} 2H${117 - corner}Q117 2 117 ${2 + corner}V${34 - corner}Q117 34 ${117 - corner} 34H${3 + corner}Q3 34 3 ${34 - corner}V${2 + corner}Q3 2 ${3 + corner} 2Z`
})
</script>
<template>
  <svg
    class="contour-frame"
    viewBox="0 0 120 36"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <defs>
      <linearGradient :id="id + '-body'" x2="0%" y2="100%">
        <stop offset="0" stop-color="var(--btn-accent)" stop-opacity=".32" />
        <stop offset=".48" stop-color="var(--btn-accent)" stop-opacity=".09" />
        <stop offset="1" stop-color="var(--btn-accent)" stop-opacity=".23" />
      </linearGradient>
      <linearGradient :id="id + '-edge'">
        <stop stop-color="var(--btn-accent)" stop-opacity=".36" />
        <stop offset=".29" stop-color="var(--btn-accent)" />
        <stop offset=".68" stop-color="var(--text-title)" stop-opacity=".75" />
        <stop offset="1" stop-color="var(--btn-accent)" stop-opacity=".36" />
      </linearGradient>
    </defs>
    <path
      :d="outline"
      :fill="'url(#' + id + '-body)'"
      :stroke="'url(#' + id + '-edge)'"
      class="contour-frame__edge"
    />
    <path
      :d="outline"
      fill="none"
      stroke="var(--btn-accent)"
      opacity=".38"
      transform="translate(4 3) scale(.9333 .8333)"
    />
  </svg>
</template>
<style scoped lang="scss">
.contour-frame {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  overflow: visible;
}
path {
  vector-effect: non-scaling-stroke;
  stroke-linejoin: round;
  stroke-linecap: round;
  stroke-width: var(--btn-border-w);
}
</style>
