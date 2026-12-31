/** @fileoverview 提供图元通用绘制样式生成与节点根部 CSS 自定义属性注入。 */
import { cssVarChain, resolveAccent, sanitizeCssValue } from './cssValue'
import { lenToCss, placementCss } from './placement'
import { keepUprightCss } from './transform'
import type { Twin2dAnimKind, Twin2dDefaultStatus } from './kinds'
import type { Twin2dNode, Twin2dNodeStyle } from './types'
import type { Twin2dLen, Twin2dPrim, Twin2dTransition } from './typesPrim'

/** 图元绘制输出，包含内联样式、类名和属性。 */
export interface Twin2dPaintOut {
  style: Record<string, string>
  classes: readonly string[]
  attrs: Record<string, string>
}

/** 图元绘制所需的节点、父盒尺寸与实例前缀上下文。 */
export interface Twin2dPaintCtx {
  node: Twin2dNode
  boxW: number
  boxH: number
  idPrefix: string
}

// 盒图元默认输出的基础布局约束样式
export const TWIN_2D_BOX_CONSTANTS: Readonly<Record<string, string>> =
  Object.freeze({
    'min-width': '0',
    'min-height': '0',
    'box-sizing': 'border-box',
  })

// 节点状态档位到状态指示色变量的映射
const STATUS_COLORS: Readonly<Record<Twin2dDefaultStatus, string | null>> =
  Object.freeze({
    online: 'var(--state-success)',
    offline: 'var(--state-idle)',
    warning: 'var(--state-warning)',
    alarm: 'var(--state-danger)',
    hidden: null,
  })

// 关键帧动画档位对应的 CSS 类名映射
export const TWIN_2D_ANIM_CLASSES: Readonly<Record<Twin2dAnimKind, string>> =
  Object.freeze({
    none: '',
    pulse: 't2-anim-pulse',
    blink: 't2-anim-blink',
    breathe: 't2-anim-breathe',
    dash: 't2-anim-dash',
  })

// 控制关键帧动画时长的自定义属性名
export const TWIN_2D_ANIM_DURATION_VAR = '--t2-anim-dur'

const FILL_A = 'var(--surface-panel)' // 节点渐变起始表面色令牌
const FILL_B = 'var(--surface-raised)' // 节点渐变结束表面色令牌
const ROOT_ANIM_DURATION_MS = 1000 // 节点根级默认动画时长
const DEFAULT_TRANSFORM_ORIGIN = '50% 50%' // 图元默认变换基点
const DEFAULT_EASING = 'ease' // 默认过渡缓动函数
const NO_TRANSFORM = 'none' // 无变换标识值

/**
 * 获取指定状态对应的指示点颜色，隐藏状态返回空。
 * @param status 节点生效状态档位
 */
export function statusColor(status: Twin2dDefaultStatus): string | null {
  return STATUS_COLORS[status]
}

/**
 * 将过渡配置转换为 CSS 过渡样式取值。
 * @param transition 图元过渡配置
 */
function transitionCss(transition: Twin2dTransition | null): string | null {
  if (transition === null || transition.props.length === 0) return null
  const easing = sanitizeCssValue(transition.easing, DEFAULT_EASING)
  return transition.props
    .map((prop) => `${prop} ${transition.durationMs}ms ${easing}`)
    .join(', ')
}

/**
 * 合成摆位位移、保持正立变换及图元自身旋转与缩放。
 * @param placed 摆位阶段产生的位移变换字符串
 * @param prim 图元配置
 * @param node 所属节点实例
 */
function transformCss(
  placed: string | undefined,
  prim: Twin2dPrim,
  node: Twin2dNode,
): string | null {
  const parts: string[] = []
  if (placed !== undefined) parts.push(placed)
  if (prim.keepUpright) {
    const upright = keepUprightCss(node)
    if (upright !== NO_TRANSFORM) parts.push(upright)
  }
  if (prim.rotate !== 0) parts.push(`rotate(${prim.rotate}deg)`)
  if (prim.scale !== 1) parts.push(`scale(${prim.scale})`)
  return parts.length === 0 ? null : parts.join(' ')
}

const CONTENT_WIDTH = 'max-content' // 单侧定位时按内容宽度展开的取值

/**
 * 计算图元的宽度 CSS 取值。
 * @param prim 图元配置
 * @param placed 摆位阶段产生的定位样式
 */
function widthCss(prim: Twin2dPrim, placed: Record<string, string>): string {
  const width = lenToCss(prim.size.w)
  if (width !== 'auto' || placed['position'] !== 'absolute') return width
  const pinnedLeft = placed['left'] !== undefined
  const pinnedRight = placed['right'] !== undefined
  return pinnedLeft === pinnedRight ? width : CONTENT_WIDTH
}

/**
 * 生成图元的宽高尺寸样式声明。
 * @param prim 图元配置
 * @param placed 摆位阶段产生的定位样式
 */
function sizeCss(
  prim: Twin2dPrim,
  placed: Record<string, string>,
): Record<string, string> {
  if (prim.at.kind === 'fill') return {}
  return { width: widthCss(prim, placed), height: lenToCss(prim.size.h) }
}

/**
 * 生成图元的最小与最大宽度样式声明。
 * @param minWidth 最小宽度限制
 * @param maxWidth 最大宽度限制
 */
function widthLimitCss(
  minWidth: Twin2dLen | null,
  maxWidth: Twin2dLen | null,
): Record<string, string> {
  const style: Record<string, string> = {}
  if (minWidth !== null) style['min-width'] = lenToCss(minWidth)
  if (maxWidth !== null) style['max-width'] = lenToCss(maxWidth)
  return style
}

/**
 * 将图元指针事件档位映射为 CSS 取值。
 * @param value 指针事件档位
 */
function pointerEventsCss(value: Twin2dPrim['pointerEvents']): string {
  return value === 'none' ? 'none' : 'inherit'
}

/**
 * 生成图元通用基类的内联样式、动画类名与空属性对象。
 * @param prim 已归一化的图元配置
 * @param ctx 绘制上下文信息
 */
export function paintBase(
  prim: Twin2dPrim,
  ctx: Twin2dPaintCtx,
): Twin2dPaintOut {
  if (prim.hidden) return { style: {}, classes: [], attrs: {} }
  const placed = placementCss(prim.at, ctx.boxW, ctx.boxH)
  const style: Record<string, string> = {
    ...placed,
    ...sizeCss(prim, placed),
    ...widthLimitCss(prim.minWidth, prim.maxWidth),
    'z-index': String(prim.z),
    opacity: String(prim.opacity),
    'transform-origin': sanitizeCssValue(
      prim.transformOrigin,
      DEFAULT_TRANSFORM_ORIGIN,
    ),
    'pointer-events': pointerEventsCss(prim.pointerEvents),
  }
  const transform = transformCss(placed['transform'], prim, ctx.node)
  if (transform !== null) style['transform'] = transform
  const transition = transitionCss(prim.transition)
  if (transition !== null) style['transition'] = transition
  const classes: string[] = []
  const anim = prim.anim
  if (anim !== null && anim.kind !== 'none') {
    classes.push(TWIN_2D_ANIM_CLASSES[anim.kind])
    style[TWIN_2D_ANIM_DURATION_VAR] = `${anim.durationMs}ms`
  }
  return { style, classes, attrs: {} }
}

/**
 * 生成节点根元素需要注入的主题与状态自定义属性映射。
 * @param node 节点实例
 * @param style 节点采用的样式定义
 * @param accentOverride 变体覆盖强调色
 * @param status 节点生效状态档位
 */
export function injectVars(
  node: Twin2dNode,
  style: Twin2dNodeStyle,
  accentOverride: string,
  status: Twin2dDefaultStatus,
): Record<string, string> {
  const override = sanitizeCssValue(accentOverride, '')
  const accent = resolveAccent(
    override !== '' ? override : node.accent,
    style.accent,
  )
  const vars: Record<string, string> = {
    '--t2-accent': accent,
    '--t2-badge': cssVarChain(sanitizeCssValue(node.badgeColor, ''), accent),
    '--t2-fill-a': FILL_A,
    '--t2-fill-b': FILL_B,
    [TWIN_2D_ANIM_DURATION_VAR]: `${ROOT_ANIM_DURATION_MS}ms`,
  }
  const dot = statusColor(status)
  if (dot !== null) vars['--t2-status'] = dot
  return vars
}
