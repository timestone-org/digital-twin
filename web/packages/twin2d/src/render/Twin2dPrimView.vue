<script setup lang="ts">
/**
 * @fileoverview 图元树递归渲染组件，按图元类型分发盒容器、矢量图形、图标与文本渲染。
 */
import { computed } from 'vue'

import { twin2dIconUrl } from '../assets'
import { paintBox } from '../paintBox'
import { paintText, resolveTxtContent, txtTitleAttrs } from '../paintText'
import { posDim } from '../sanitize'
import { evalCondition } from '../variants'
import Twin2dGlyph from './Twin2dGlyph.vue'
import Twin2dVec from './Twin2dVec.vue'
import type { Twin2dPaintCtx, Twin2dPaintOut } from '../paintCommon'
import type {
  Twin2dIconResolver,
  Twin2dSlotRead,
  Twin2dTextCtx,
} from '../paintText'
import type {
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dInset,
  Twin2dLen,
  Twin2dPrim,
  Twin2dTxtPrim,
  Twin2dTxtSrc,
  Twin2dVecPrim,
} from '../typesPrim'
import type { Twin2dVariantCtx } from '../variants'

defineOptions({ name: 'Twin2dPrimView' })

const MIN_BOX = 1 // 盒尺寸最小下限
const PERCENT = 100 // 百分比换算分母

/** 按槽键取口径与读数，与 `Twin2dTextCtx` 上的那一项同型。 */
type Twin2dSlotReader = Twin2dTextCtx['readSlot']

/** box 的一个子节点及其读槽函数。 */
interface Twin2dBoxChild {
  prim: Twin2dPrim
  readSlot: Twin2dSlotReader
}

/** box 一档模板要的那一份：自己的画法、子树，以及子树该用的上下文。 */
interface Twin2dBoxView {
  paint: Twin2dPaintOut
  children: readonly Twin2dBoxChild[]
  childCtx: Twin2dPaintCtx
}

/** txt 一档模板要的那一份：画法、`title` 属性与已格式化好的显示串。 */
interface Twin2dTxtView {
  paint: Twin2dPaintOut
  attrs: Record<string, string>
  content: string
}

const props = defineProps<{
  /** 已归一化并合过变体补丁的图元。 */
  prim: Twin2dPrim
  /** 节点实例、本图元的盒尺寸与本次挂载的实例前缀。 */
  ctx: Twin2dPaintCtx
  /** `when` 的求值上下文，与 `applyVariants` 用的是同一份。 */
  variant: Twin2dVariantCtx
  /** 按槽键读取槽位定义与实时读数的回调。 */
  readSlot?: Twin2dSlotReader
  /** 素材图标地址解析函数。 */
  resolveIcon?: Twin2dIconResolver
}>()

/**
 * 将长度值换算为设计像素。
 * @param len 长度值
 * @param parent 父级对应轴尺寸
 */
function lenToPx(len: Twin2dLen, parent: number): number {
  if (typeof len === 'number') return len
  if (!len.endsWith('%')) return parent
  return (parent * Number.parseFloat(len)) / PERCENT
}

/**
 * 计算填充定位模式下盒图元的内部宽高。
 * @param inset 四向内缩值
 * @param ctx 图元渲染上下文
 */
function fillBox(inset: Twin2dInset, ctx: Twin2dPaintCtx): [number, number] {
  const [top, right, bottom, left] = inset
  return [
    ctx.boxW - lenToPx(left, ctx.boxW) - lenToPx(right, ctx.boxW),
    ctx.boxH - lenToPx(top, ctx.boxH) - lenToPx(bottom, ctx.boxH),
  ]
}

/**
 * 生成盒图元子树的渲染上下文。
 * @param prim 盒图元
 * @param ctx 当前图元渲染上下文
 */
function childCtxOf(prim: Twin2dBoxPrim, ctx: Twin2dPaintCtx): Twin2dPaintCtx {
  const [w, h] =
    prim.at.kind === 'fill'
      ? fillBox(prim.at.inset, ctx)
      : [lenToPx(prim.size.w, ctx.boxW), lenToPx(prim.size.h, ctx.boxH)]
  return { ...ctx, boxW: posDim(w, MIN_BOX), boxH: posDim(h, MIN_BOX) }
}

/**
 * 判断图元在当前变体上下文下是否可见。
 * @param prim 待判定图元
 * @param variant 变体求值上下文
 */
function isPrimVisible(prim: Twin2dPrim, variant: Twin2dVariantCtx): boolean {
  return (
    !prim.hidden && (prim.when === null || evalCondition(prim.when, variant))
  )
}

/**
 * 获取紧跟在槽位文本后的可见字面量单位文本。
 * @param children 同级图元列表
 * @param index 当前图元索引
 * @param variant 变体求值上下文
 */
function siblingUnitText(
  children: readonly Twin2dPrim[],
  index: number,
  variant: Twin2dVariantCtx,
): string | null {
  const current = children[index]
  if (current?.kind !== 'txt' || current.src.kind !== 'slot') return null
  for (let next = index + 1; next < children.length; next += 1) {
    const sibling = children[next]
    if (sibling === undefined || !isPrimVisible(sibling, variant)) continue
    if (sibling.kind === 'txt' && sibling.src.kind === 'lit') {
      const unit = sibling.src.text.trim()
      return unit === '' ? null : unit
    }
    return null
  }
  return null
}

/**
 * 包装子图元的读槽函数，避免与相邻单位文本重复显示单位。
 * @param read 原始读槽函数
 * @param siblingUnit 相邻字面量单位文本
 */
function childSlotReader(
  read: Twin2dSlotReader,
  siblingUnit: string | null,
): Twin2dSlotReader {
  if (siblingUnit === null) return read
  return (key) => {
    const hit = read(key)
    if (hit === null || hit.slot.unit.trim() !== siblingUnit) return hit
    return { ...hit, slot: { ...hit.slot, unit: '' } }
  }
}

/**
 * 构建盒图元的渲染视图数据。
 * @param prim 盒图元
 * @param ctx 当前图元渲染上下文
 * @param variant 变体求值上下文
 * @param read 读槽函数
 */
function boxViewOf(
  prim: Twin2dBoxPrim,
  ctx: Twin2dPaintCtx,
  variant: Twin2dVariantCtx,
  read: Twin2dSlotReader,
): Twin2dBoxView {
  return {
    paint: paintBox(prim, ctx),
    children: prim.children.map((child, index) => ({
      prim: child,
      readSlot: childSlotReader(
        read,
        siblingUnitText(prim.children, index, variant),
      ),
    })),
    childCtx: childCtxOf(prim, ctx),
  }
}

/**
 * 读取槽位来源文本对应的槽位读数。
 * @param src 文本来源配置
 * @param read 读槽函数
 */
function slotReadOf(
  src: Twin2dTxtSrc,
  read: Twin2dSlotReader,
): Twin2dSlotRead | null {
  return src.kind === 'slot' ? read(src.slot) : null
}

/**
 * 构建文本图元的渲染视图数据。
 * @param prim 文本图元
 * @param ctx 当前图元渲染上下文
 * @param read 读槽函数
 */
function txtViewOf(
  prim: Twin2dTxtPrim,
  ctx: Twin2dPaintCtx,
  read: Twin2dSlotReader,
): Twin2dTxtView {
  const content = resolveTxtContent(prim.src, {
    node: ctx.node,
    readSlot: read,
  })
  const paint = paintText(prim, ctx, slotReadOf(prim.src, read))
  return {
    paint,
    attrs: { ...txtTitleAttrs(prim, content), ...paint.attrs },
    content,
  }
}

const slotReader = computed<Twin2dSlotReader>(
  () => props.readSlot ?? (() => null),
)

const iconResolver = computed<Twin2dIconResolver>(
  () => props.resolveIcon ?? twin2dIconUrl,
)

const visible = computed(() => isPrimVisible(props.prim, props.variant))

const box = computed<Twin2dBoxView | null>(() => {
  const prim = props.prim
  return visible.value && prim.kind === 'box'
    ? boxViewOf(prim, props.ctx, props.variant, slotReader.value)
    : null
})

const vec = computed<Twin2dVecPrim | null>(() => {
  const prim = props.prim
  return visible.value && prim.kind === 'vec' ? prim : null
})

const ico = computed<Twin2dIcoPrim | null>(() => {
  const prim = props.prim
  return visible.value && prim.kind === 'ico' ? prim : null
})

const txt = computed<Twin2dTxtView | null>(() => {
  const prim = props.prim
  return visible.value && prim.kind === 'txt'
    ? txtViewOf(prim, props.ctx, slotReader.value)
    : null
})
</script>

<template>
  <div
    v-if="box !== null"
    class="t2-prim"
    :class="box.paint.classes"
    :style="box.paint.style"
    :data-prim-id="prim.id"
  >
    <Twin2dPrimView
      v-for="item in box.children"
      :key="item.prim.id"
      :prim="item.prim"
      :ctx="box.childCtx"
      :variant="variant"
      :read-slot="item.readSlot"
      :resolve-icon="iconResolver"
    />
  </div>
  <Twin2dVec
    v-else-if="vec !== null"
    class="t2-prim"
    :data-prim-id="prim.id"
    :prim="vec"
    :ctx="ctx"
  />
  <Twin2dGlyph
    v-else-if="ico !== null"
    class="t2-prim"
    :data-prim-id="prim.id"
    :prim="ico"
    :ctx="ctx"
    :resolve-icon="iconResolver"
  />
  <div
    v-else-if="txt !== null"
    class="t2-prim"
    :class="txt.paint.classes"
    :style="txt.paint.style"
    :data-prim-id="prim.id"
    v-bind="txt.attrs"
  >
    {{ txt.content }}
  </div>
</template>
