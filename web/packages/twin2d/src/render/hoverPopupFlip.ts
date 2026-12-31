/**
 * @fileoverview 悬浮卡边界避让的 DOM 操作：进入节点时检测越出舞台的悬浮卡并翻转至另一侧。
 */
import { mirroredChildOffset, popupFlipOffset } from '../popupFlip'
import type { Twin2dSpan } from '../popupFlip'

const FLIP_ATTR = 'data-t2-flipped' // 已翻转元素标记属性
const STAGE_SELECTOR = '.t2-stage' // 舞台边界容器选择器
const VIEWPORT_SELECTOR = '.t2-stage__viewport' // 视口缩放容器选择器
const HIDDEN_OPACITY = '0' // 悬停前隐藏状态的不透明度
const MIRROR_Y = '1 -1' // 竖向镜像缩放值

/**
 * 获取元素的竖向屏幕区间。
 * @param el 目标元素
 */
function spanOf(el: Element): Twin2dSpan {
  const rect = el.getBoundingClientRect()
  return { start: rect.top, end: rect.bottom }
}

/**
 * 判断元素是否为悬停时显形的悬浮卡。
 * @param el 待检查的子图元元素
 */
function isHoverPopup(el: HTMLElement): boolean {
  return (
    el.style.opacity === HIDDEN_OPACITY &&
    el.style.pointerEvents === 'none' &&
    el.style.position === 'absolute'
  )
}

const ZERO_EPSILON = 1e-6 // 浮点归零判定阈值

/**
 * 解析节点根元素的线性变换矩阵分量。
 * @param root 节点根元素
 */
function linearMatrixOf(
  root: HTMLElement,
): readonly [number, number, number, number] {
  const inline = root.style.transform
  const computed = inline !== '' ? inline : getComputedStyle(root).transform
  const matrixMatch =
    /matrix\(\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)\s*,\s*([-\d.eE]+)\s*,/.exec(
      computed,
    )
  if (matrixMatch !== null) {
    const a = Number(matrixMatch[1])
    const b = Number(matrixMatch[2])
    const c = Number(matrixMatch[3])
    const d = Number(matrixMatch[4])
    if (
      Number.isFinite(a) &&
      Number.isFinite(b) &&
      Number.isFinite(c) &&
      Number.isFinite(d)
    ) {
      return [a, b, c, d]
    }
  }
  const rotMatch = /rotate\(\s*([-\d.eE]+)deg\s*\)/i.exec(computed)
  const scaleMatch = /scale\(\s*([-\d.eE]+)(?:\s*,\s*([-\d.eE]+))?\s*\)/i.exec(
    computed,
  )
  const deg = rotMatch !== null ? Number(rotMatch[1]) : 0
  const sx = scaleMatch !== null ? Number(scaleMatch[1]) : 1
  const sy =
    scaleMatch !== null && scaleMatch[2] !== undefined
      ? Number(scaleMatch[2])
      : sx
  if (!Number.isFinite(deg) || !Number.isFinite(sx) || !Number.isFinite(sy)) {
    return [1, 0, 0, 1]
  }
  const rad = (deg * Math.PI) / 180
  const cos = Math.cos(rad)
  const sin = Math.sin(rad)
  return [sx * cos, sx * sin, -sy * sin, sy * cos]
}

/**
 * 将竖向位移转换到节点根元素的局部坐标系。
 * @param root 节点根元素
 * @param dy 竖向位移
 */
function verticalDeltaToLocal(
  root: HTMLElement,
  dy: number,
): { dx: number; dy: number } {
  const [a, b, c, d] = linearMatrixOf(root)
  const det = a * d - b * c
  if (!Number.isFinite(det) || Math.abs(det) < ZERO_EPSILON) {
    return { dx: 0, dy }
  }
  const rawDx = (-c / det) * dy
  const rawDy = (a / det) * dy
  return {
    dx: Math.abs(rawDx) < ZERO_EPSILON ? 0 : rawDx,
    dy: Math.abs(rawDy) < ZERO_EPSILON ? 0 : rawDy,
  }
}

/**
 * 将像素数值格式化为 CSS 坐标串。
 * @param value 像素值
 */
function pxCoord(value: number): string {
  return value === 0 ? '0' : `${value}px`
}

/**
 * 对元素应用位移与可选的竖向镜像并记录翻转标记。
 * @param el 目标元素
 * @param dx 局部横向位移
 * @param dy 局部竖向位移
 * @param mirror 是否竖向镜像
 */
function shift(
  el: HTMLElement | SVGElement,
  dx: number,
  dy: number,
  mirror: boolean,
): void {
  el.style.setProperty('translate', `${pxCoord(dx)} ${pxCoord(dy)}`)
  if (mirror) el.style.setProperty('scale', MIRROR_Y)
  el.setAttribute(FLIP_ATTR, '')
}

/**
 * 将悬浮卡内绝对定位的子元素沿中线镜像对折。
 * @param root 节点根元素
 * @param popup 已翻转的悬浮卡元素
 * @param popupSpan 悬浮卡翻转前的屏幕区间
 */
function mirrorEdgeChildren(
  root: HTMLElement,
  popup: HTMLElement,
  popupSpan: Twin2dSpan,
): void {
  const height = popupSpan.end - popupSpan.start
  const scale = popup.offsetHeight > 0 ? height / popup.offsetHeight : 0
  if (scale <= 0) return
  for (const child of Array.from(popup.children)) {
    if (!(child instanceof HTMLElement || child instanceof SVGElement)) continue
    if (child.style.position !== 'absolute') continue
    const span = spanOf(child)
    const dy = mirroredChildOffset(
      height,
      span.start - popupSpan.start,
      span.end - span.start,
    )
    const local = verticalDeltaToLocal(root, dy / scale)
    shift(child, local.dx, local.dy, child instanceof SVGElement)
  }
}

/**
 * 清除节点下所有悬浮卡及其子元素的翻转位移与标记。
 * @param root 节点根元素
 */
export function resetHoverPopups(root: HTMLElement): void {
  for (const el of Array.from(root.querySelectorAll(`[${FLIP_ATTR}]`))) {
    if (!(el instanceof HTMLElement || el instanceof SVGElement)) continue
    el.style.removeProperty('translate')
    el.style.removeProperty('scale')
    el.removeAttribute(FLIP_ATTR)
  }
}

/**
 * 在节点进入时将越出舞台边界的悬浮卡翻转至另一侧。
 * @param root 节点根元素
 */
export function flipHoverPopups(root: HTMLElement): void {
  resetHoverPopups(root)
  const stage = root.closest(STAGE_SELECTOR)
  const viewport = root.closest(VIEWPORT_SELECTOR)
  if (!(viewport instanceof HTMLElement) || stage === null) return
  const viewportSpan = spanOf(viewport)
  const offsetHeight = viewport.offsetHeight
  if (offsetHeight <= 0) return
  const stageScale = (viewportSpan.end - viewportSpan.start) / offsetHeight
  if (stageScale <= 0) return
  const bounds = spanOf(stage)
  const node = spanOf(root)
  for (const child of Array.from(root.children)) {
    if (!(child instanceof HTMLElement) || !isHoverPopup(child)) continue
    const popupSpan = spanOf(child)
    const dy = popupFlipOffset(node, popupSpan, bounds)
    if (dy === null) continue
    const local = verticalDeltaToLocal(root, dy / stageScale)
    shift(child, local.dx, local.dy, false)
    mirrorEdgeChildren(root, child, popupSpan)
  }
}
