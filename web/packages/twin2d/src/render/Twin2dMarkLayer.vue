<script setup lang="ts">
/**
 * @fileoverview 标注层组件，在单个 SVG 层内按文档序渲染指定层级的标注集合。
 */
import { computed } from 'vue'

import { posDim } from '../sanitize'
import Twin2dMarkShape from './Twin2dMarkShape.vue'
import type { Twin2dMark } from '../types'

const MIN_CANVAS = 1 // 画布 viewBox 最小尺寸

const props = defineProps<{
  /** 这一层要画的标注，文档序即绘制序。 */
  marks: readonly Twin2dMark[]
  /** 画布宽（设计像素）。 */
  width: number
  /** 画布高（设计像素）。 */
  height: number
}>()

const viewBox = computed(() => {
  const w = posDim(props.width, MIN_CANVAS)
  const h = posDim(props.height, MIN_CANVAS)
  return `0 0 ${w} ${h}`
})
</script>

<template>
  <svg
    class="t2-marks"
    :viewBox="viewBox"
    :width="width"
    :height="height"
    aria-hidden="true"
  >
    <Twin2dMarkShape v-for="mark in marks" :key="mark.id" :mark="mark" />
  </svg>
</template>
