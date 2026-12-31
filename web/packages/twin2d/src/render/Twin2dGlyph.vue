<script setup lang="ts">
/**
 * @fileoverview 图标图元渲染组件，按图标来源分别渲染注册图标、内置精灵图标、素材图片或手绘矢量图形。
 */
import { DtIcon } from '@dt/ui'
import { computed } from 'vue'

import { paintIco, resolveIcoSrc } from '../paintText'
import { svgPaintLayers, svgShapeAttrs, svgShapeTag } from '../paintVec'
import type { Twin2dPaintCtx } from '../paintCommon'
import type { Twin2dIconResolver } from '../paintText'
import type { Twin2dSvgTag } from '../paintVec'
import type {
  Twin2dDrawPart,
  Twin2dGradient,
  Twin2dIcoPrim,
  Twin2dSize,
} from '../typesPrim'

const SPRITE_VIEW_BOX = '0 0 48 48' // 内置图标外壳 viewBox
const DRAW_COORD = 'px' // 手绘路径坐标单位
const DRAW_BOX = 1 // px 坐标模式占位尺寸
const KEY_SEP = '|' // 序号与绘制层键分隔符
const NO_GRADIENTS: readonly Twin2dGradient[] = [] // 手绘模式空渐变列表

/** 传给 DtIcon 的边长；缺席即用它自己的缺省。 */
type Twin2dIconSizeProps = { size?: number }

/** 手绘一档里的一遍绘制：元素名 + 几何与上色属性。 */
interface Twin2dDrawLayer {
  key: string
  tag: Twin2dSvgTag
  attrs: Record<string, string>
}

/** 图标分支的渲染视图数据。 */
type Twin2dGlyphView =
  | { kind: 'none' }
  | { kind: 'name'; name: string; sizeProps: Twin2dIconSizeProps }
  | { kind: 'sprite'; href: string }
  | { kind: 'asset'; url: string }
  | { kind: 'draw'; viewBox: string; layers: readonly Twin2dDrawLayer[] }

const NO_GLYPH: Twin2dGlyphView = { kind: 'none' } // 不渲染占位视图

const props = defineProps<{
  /** 已归一化并合过变体补丁的 ico 图元。 */
  prim: Twin2dIcoPrim
  /** 节点实例、父级盒尺寸与本次挂载的实例前缀。 */
  ctx: Twin2dPaintCtx
  /** 素材库图标解析槽，缺省走应用壳配置。 */
  resolveIcon?: Twin2dIconResolver
}>()

/**
 * 提取传给 DtIcon 的数值边长属性。
 * @param size 图元盒宽高
 */
function iconSizeProps(size: Twin2dSize): Twin2dIconSizeProps {
  return typeof size.w === 'number' ? { size: size.w } : {}
}

/**
 * 将手绘部件展开为 SVG 绘制层列表。
 * @param parts 手绘部件列表
 * @param idPrefix 实例 id 前缀
 */
function drawLayersOf(
  parts: readonly Twin2dDrawPart[],
  idPrefix: string,
): Twin2dDrawLayer[] {
  return parts.flatMap((part, order) => {
    const tag = svgShapeTag(part.shape)
    const geometry = svgShapeAttrs(part.shape, DRAW_COORD, DRAW_BOX, DRAW_BOX)
    const painted = svgPaintLayers(
      part.fill,
      part.strokes,
      NO_GRADIENTS,
      idPrefix,
    )
    return painted.map((layer) => ({
      key: `${order}${KEY_SEP}${layer.key}`,
      tag,
      attrs: { ...geometry, ...layer.attrs },
    }))
  })
}

/** 根据图元配置解析当前应渲染的图标分支。 */
const view = computed<Twin2dGlyphView>(() => {
  if (props.prim.hidden) return NO_GLYPH
  const src = resolveIcoSrc(props.prim.src, props.resolveIcon)
  if (src.kind === 'name') {
    return {
      kind: 'name',
      name: src.name,
      sizeProps: iconSizeProps(props.prim.size),
    }
  }
  if (src.kind === 'sprite') return { kind: 'sprite', href: `#${src.id}` }
  if (src.kind === 'asset') return { kind: 'asset', url: src.url }
  if (src.kind === 'draw') {
    return {
      kind: 'draw',
      viewBox: `0 0 ${src.viewBox[0]} ${src.viewBox[1]}`,
      layers: drawLayersOf(src.parts, props.ctx.idPrefix),
    }
  }
  return NO_GLYPH
})

const paint = computed(() => paintIco(props.prim, props.ctx))
</script>

<template>
  <DtIcon
    v-if="view.kind === 'name'"
    class="t2-glyph"
    :class="paint.classes"
    :style="paint.style"
    :name="view.name"
    v-bind="view.sizeProps"
  />
  <svg
    v-else-if="view.kind === 'sprite'"
    class="t2-glyph"
    :class="paint.classes"
    :style="paint.style"
    :viewBox="SPRITE_VIEW_BOX"
    aria-hidden="true"
    focusable="false"
  >
    <use :href="view.href" />
  </svg>
  <img
    v-else-if="view.kind === 'asset'"
    class="t2-glyph"
    :class="paint.classes"
    :style="paint.style"
    :src="view.url"
    alt=""
  />
  <svg
    v-else-if="view.kind === 'draw'"
    class="t2-glyph"
    :class="paint.classes"
    :style="paint.style"
    :viewBox="view.viewBox"
    aria-hidden="true"
    focusable="false"
  >
    <component
      :is="layer.tag"
      v-for="layer in view.layers"
      :key="layer.key"
      v-bind="layer.attrs"
    />
  </svg>
</template>

<style scoped lang="scss">
.t2-glyph {
  display: block;
}
img.t2-glyph {
  object-fit: contain;
}
</style>
