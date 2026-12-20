<script setup lang="ts">
/**
 * @fileoverview 矢量图元渲染组件，输出 SVG 容器、局部渐变定义与多遍描边填充图层。
 */
import { computed } from 'vue'

import {
  paintVec,
  svgGradientAttrs,
  svgPaintLayers,
  svgPrimIdPrefix,
  svgShapeAttrs,
  svgShapeTag,
  svgStopAttrs,
} from '../paintVec'
import type { Twin2dPaintCtx } from '../paintCommon'
import type { Twin2dSvgLayer } from '../paintVec'
import type { Twin2dGradientStop, Twin2dVecPrim } from '../typesPrim'

// 渐变类型对应的 SVG 元素标签名
const GRADIENT_TAGS = {
  linear: 'linearGradient',
  radial: 'radialGradient',
} as const

/** 一个局部渐变的 `<defs>` 条目：元素名、属性与它的色标。 */
interface Twin2dGradientDef {
  id: string
  tag: string
  attrs: Record<string, string>
  stops: readonly { id: string; attrs: Record<string, string> }[]
}

const props = defineProps<{
  /** 已归一化并合过变体补丁的 vec 图元。 */
  prim: Twin2dVecPrim
  /** 节点实例、父级盒尺寸与本次挂载的实例前缀。 */
  ctx: Twin2dPaintCtx
}>()

const paint = computed(() => paintVec(props.prim, props.ctx))

const shapeTag = computed(() => svgShapeTag(props.prim.shape))

const idPrefix = computed(() =>
  svgPrimIdPrefix(props.ctx.idPrefix, props.prim.id),
)

const gradientDefs = computed<Twin2dGradientDef[]>(() =>
  props.prim.gradients.map((gradient) => ({
    id: gradient.id,
    tag: GRADIENT_TAGS[gradient.kind],
    attrs: svgGradientAttrs(gradient, idPrefix.value),
    stops: gradient.stops.map((stop: Twin2dGradientStop) => ({
      id: stop.id,
      attrs: svgStopAttrs(stop),
    })),
  })),
)

const layers = computed<Twin2dSvgLayer[]>(() => {
  const geometry = svgShapeAttrs(
    props.prim.shape,
    props.prim.coord,
    props.ctx.boxW,
    props.ctx.boxH,
  )
  const painted = svgPaintLayers(
    props.prim.fill,
    props.prim.strokes,
    props.prim.gradients,
    idPrefix.value,
  )
  return painted.map((layer) => ({
    key: layer.key,
    attrs: { ...geometry, ...layer.attrs },
  }))
})
</script>

<template>
  <svg
    v-if="!prim.hidden"
    class="t2-vec"
    :class="paint.classes"
    :style="paint.style"
    v-bind="paint.attrs"
    aria-hidden="true"
    focusable="false"
  >
    <defs v-if="gradientDefs.length > 0">
      <component
        :is="def.tag"
        v-for="def in gradientDefs"
        :key="def.id"
        v-bind="def.attrs"
      >
        <stop v-for="stop in def.stops" :key="stop.id" v-bind="stop.attrs" />
      </component>
    </defs>
    <component
      :is="shapeTag"
      v-for="layer in layers"
      :key="layer.key"
      v-bind="layer.attrs"
    />
  </svg>
</template>

<style scoped lang="scss">
.t2-vec {
  display: block;
}
</style>
