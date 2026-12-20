/** @fileoverview 浮层的定位坐标、方向翻转、箭头偏移与层级计算工具。 */

const DROPDOWN_Z = 300 // 浮层基础层级
const VIEWPORT_MARGIN = 8 // 浮层与视口边缘的最小留白
const ARROW_INSET = 10 // 箭头离浮层两端的安全距离

/** 下拉浮层宽度模式：跟随触发器、按内容自适应或显式像素宽。 */
export type DtSelectMenuWidth = 'trigger' | 'auto' | number

/** 下拉浮层定位计算输入。 */
export interface MenuPositionInput {
  /** 触发器的视口矩形信息。 */
  trigger: { top: number; bottom: number; left: number; width: number }
  /** 浮层实测高度；未测得时传 0，保持首选方向。 */
  menuHeight: number
  viewportWidth: number
  viewportHeight: number
  placement: 'bottom' | 'top'
  /** 触发器与浮层的间距。 */
  gutter?: number
  /** 浮层宽度模式，缺省跟随触发器。 */
  menuWidth?: DtSelectMenuWidth
  /** 浮层实测宽度，用于在自适应宽度模式下避免超出右边缘。 */
  menuMeasuredWidth?: number
  /** 触发器相对于视口的视觉缩放比，缺省为 1。 */
  scale?: number
}

/** 下拉浮层定位计算结果。 */
export interface MenuPositionResult {
  /** 实际展开方向，空间不足时可能与首选方向相反。 */
  placement: 'bottom' | 'top'
  style: Record<string, string>
}

/**
 * 计算视口内浮层允许的最大可视宽度。
 * @param viewportWidth 视口宽度
 */
function viewportMaxWidth(viewportWidth: number): number {
  return viewportWidth > VIEWPORT_MARGIN * 2
    ? viewportWidth - VIEWPORT_MARGIN * 2
    : viewportWidth
}

/**
 * 判断宽度配置是否为有效的正数像素值。
 * @param menuWidth 浮层宽度配置
 */
function isPositiveWidth(
  menuWidth: DtSelectMenuWidth | undefined,
): menuWidth is number {
  return (
    typeof menuWidth === 'number' && Number.isFinite(menuWidth) && menuWidth > 0
  )
}

/**
 * 归一化缩放比例，无效值回退为 1。
 * @param scale 原始缩放比例
 */
function resolveScale(scale: number | undefined): number {
  return typeof scale === 'number' && Number.isFinite(scale) && scale > 0
    ? scale
    : 1
}

/**
 * 计算触发器相对视口的视觉缩放比。
 * @param root 触发器根元素
 * @param rectWidth 触发器视口矩形宽度
 */
function resolveVisualScale(
  root: HTMLElement | null,
  rectWidth: number,
): number {
  const localWidth = root?.offsetWidth ?? 0
  if (localWidth <= 0 || rectWidth <= 0) return 1
  const ratio = rectWidth / localWidth
  return Number.isFinite(ratio) && Math.abs(ratio - 1) > 0.01 ? ratio : 1
}

/**
 * 按缩放比例与展开方向补充浮层的缩放定位样式。
 * @param style 待写入的定位样式对象
 * @param placement 实际展开方向
 * @param scale 视觉缩放比
 */
function applyMenuScale(
  style: Record<string, string>,
  placement: 'bottom' | 'top',
  scale: number,
): void {
  if (scale === 1) return
  style.scale = String(scale)
  style.transformOrigin = placement === 'bottom' ? 'top left' : 'bottom left'
}

/**
 * 计算下拉菜单的水平坐标与宽度样式。
 * @param input 菜单定位输入
 * @param scale 视觉缩放比
 */
function resolveMenuHorizontal(
  input: MenuPositionInput,
  scale: number,
): Record<string, string> {
  const { trigger, viewportWidth, menuWidth } = input
  if (isPositiveWidth(menuWidth)) {
    const maxVisualWidth = viewportMaxWidth(viewportWidth)
    const localWidth = Math.min(Math.round(menuWidth), maxVisualWidth / scale)
    const visualWidth = localWidth * scale
    const left = clamp(
      trigger.left,
      VIEWPORT_MARGIN,
      viewportWidth - visualWidth - VIEWPORT_MARGIN,
    )
    return { left: `${left}px`, width: `${localWidth}px` }
  }
  if (menuWidth === 'auto') {
    const localMaxWidth = viewportMaxWidth(viewportWidth) / scale
    const localTriggerWidth = trigger.width / scale
    const localMinWidth = Math.min(localTriggerWidth, localMaxWidth)
    const localMeasured = input.menuMeasuredWidth ?? 0
    const visualEffectiveWidth =
      Math.min(Math.max(localTriggerWidth, localMeasured), localMaxWidth) *
      scale
    const left = clamp(
      trigger.left,
      VIEWPORT_MARGIN,
      viewportWidth - visualEffectiveWidth - VIEWPORT_MARGIN,
    )
    return {
      left: `${left}px`,
      minWidth: `${localMinWidth}px`,
      width: 'max-content',
      maxWidth: `${localMaxWidth}px`,
    }
  }
  const localWidth = trigger.width / scale
  const left = Math.max(
    0,
    Math.min(trigger.left, viewportWidth - trigger.width),
  )
  return { left: `${left}px`, width: `${localWidth}px` }
}

/**
 * 算出浮层的 fixed 坐标：竖直方向按剩余空间翻转，水平方向对齐 trigger 并夹在视口内。
 * @param input trigger 矩形、浮层高度、视口尺寸与首选方向
 */
export function computeMenuPosition(
  input: MenuPositionInput,
): MenuPositionResult {
  const { trigger, menuHeight, viewportHeight } = input
  const scale = resolveScale(input.scale)
  const gutter = (input.gutter ?? 6) * scale
  const spaceBelow = viewportHeight - trigger.bottom
  const spaceAbove = trigger.top

  let placement = input.placement
  if (menuHeight > 0) {
    const needed = menuHeight * scale + gutter
    if (
      placement === 'bottom' &&
      spaceBelow < needed &&
      spaceAbove > spaceBelow
    ) {
      placement = 'top'
    } else if (
      placement === 'top' &&
      spaceAbove < needed &&
      spaceBelow > spaceAbove
    ) {
      placement = 'bottom'
    }
  }

  const style: Record<string, string> = {
    position: 'fixed',
    ...resolveMenuHorizontal(input, scale),
  }
  if (placement === 'bottom') {
    style.top = `${trigger.bottom + gutter}px`
  } else {
    style.bottom = `${viewportHeight - trigger.top + gutter}px`
  }
  applyMenuScale(style, placement, scale)
  return { placement, style }
}

/**
 * 计算浮层的层级值，确保浮于触发器所在堆叠上下文之上。
 * @param from 触发器元素
 */
export function resolveOverlayZIndex(from: HTMLElement | null): number {
  if (from === null || typeof getComputedStyle !== 'function') {
    return DROPDOWN_Z
  }
  let hostZ = 0
  for (
    let node: HTMLElement | null = from;
    node !== null && node !== document.body;
    node = node.parentElement
  ) {
    const z = Number.parseInt(getComputedStyle(node).zIndex, 10)
    if (!Number.isNaN(z)) hostZ = Math.max(hostZ, z)
  }
  return Math.max(DROPDOWN_Z, hostZ + 1)
}

/** 下拉浮层测量输入。 */
export interface MenuMeasureInput {
  root: HTMLElement | null
  menuHeight: number
  placement: 'bottom' | 'top'
  menuWidth?: DtSelectMenuWidth
  menuMeasuredWidth?: number
}

/**
 * 测量触发器并计算下拉浮层的定位与层级样式；触发器未挂载时返回空样式。
 * @param input 测量输入参数
 */
export function measureMenu(input: MenuMeasureInput): Record<string, string> {
  const rect = input.root?.getBoundingClientRect()
  if (rect === undefined) return {}
  const scale = resolveVisualScale(input.root, rect.width)
  const position = computeMenuPosition({
    trigger: rect,
    menuHeight: input.menuHeight,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    placement: input.placement,
    ...(scale === 1 ? {} : { scale }),
    ...(input.menuWidth === undefined ? {} : { menuWidth: input.menuWidth }),
    ...(input.menuMeasuredWidth === undefined
      ? {}
      : { menuMeasuredWidth: input.menuMeasuredWidth }),
  })
  return {
    ...position.style,
    zIndex: String(resolveOverlayZIndex(input.root)),
  }
}

export const DT_OVERLAY_SIDES = ['top', 'bottom', 'left', 'right'] as const // 浮层支持的展开方向
/** 浮层展开方向。 */
export type DtOverlaySide = (typeof DT_OVERLAY_SIDES)[number]
/** 浮层沿自由轴的对齐方式。 */
export type DtOverlayAlign = 'start' | 'center' | 'end'

/** 锚定触发器的四边视口坐标。 */
export interface AnchoredRect {
  top: number
  bottom: number
  left: number
  right: number
}

/** 内容自适应浮层的定位计算输入。 */
export interface AnchoredPositionInput {
  trigger: AnchoredRect
  /** 浮层实测尺寸；未测得时传 0，保持首选方向。 */
  overlay: { width: number; height: number }
  viewportWidth: number
  viewportHeight: number
  side: DtOverlaySide
  /** 沿自由轴的对齐方式，缺省居中。 */
  align?: DtOverlayAlign
  /** 触发器与浮层的间距。 */
  gutter?: number
}

/** 内容自适应浮层的定位计算结果。 */
export interface AnchoredPositionResult {
  /** 实际方向，空间不足时可能翻转到对侧。 */
  side: DtOverlaySide
  style: Record<string, string>
  /** 箭头相对浮层起边的偏移。 */
  arrowOffset: number
}

// 各展开方向对应的对侧方向
const OPPOSITE: Record<DtOverlaySide, DtOverlaySide> = {
  top: 'bottom',
  bottom: 'top',
  left: 'right',
  right: 'left',
}

/**
 * 将数值夹取到指定区间内；上界小于下界时取下界。
 * @param value 待夹取的数值
 * @param lo 区间下界
 * @param hi 区间上界
 */
function clamp(value: number, lo: number, hi: number): number {
  return hi < lo ? lo : Math.min(Math.max(value, lo), hi)
}

/**
 * 判断展开方向是否为上下方向。
 * @param side 展开方向
 */
function isVertical(side: DtOverlaySide): boolean {
  return side === 'top' || side === 'bottom'
}

/**
 * 计算触发器指定一侧到视口边界的可用空间。
 * @param input 定位输入参数
 * @param side 展开方向
 */
function spaceOn(input: AnchoredPositionInput, side: DtOverlaySide): number {
  const { trigger } = input
  if (side === 'top') return trigger.top
  if (side === 'bottom') return input.viewportHeight - trigger.bottom
  if (side === 'left') return trigger.left
  return input.viewportWidth - trigger.right
}

/**
 * 根据主轴可用空间决定实际展开方向。
 * @param input 定位输入参数
 */
function resolveSide(input: AnchoredPositionInput): DtOverlaySide {
  const extent = isVertical(input.side)
    ? input.overlay.height
    : input.overlay.width
  if (extent <= 0) return input.side
  const needed = extent + (input.gutter ?? VIEWPORT_MARGIN)
  const here = spaceOn(input, input.side)
  const there = spaceOn(input, OPPOSITE[input.side])
  return here < needed && there > here ? OPPOSITE[input.side] : input.side
}

/**
 * 计算浮层沿主轴方向的坐标。
 * @param input 定位输入参数
 * @param side 实际展开方向
 */
function mainAxis(input: AnchoredPositionInput, side: DtOverlaySide): number {
  const gutter = input.gutter ?? VIEWPORT_MARGIN
  const { trigger, overlay } = input
  if (side === 'bottom') return trigger.bottom + gutter
  if (side === 'top') return trigger.top - gutter - overlay.height
  if (side === 'right') return trigger.right + gutter
  return trigger.left - gutter - overlay.width
}

/**
 * 计算浮层沿自由轴方向的坐标，并限制在视口留白范围内。
 * @param input 定位输入参数
 * @param side 实际展开方向
 */
function crossAxis(input: AnchoredPositionInput, side: DtOverlaySide): number {
  const vertical = isVertical(side)
  const { trigger, overlay } = input
  const start = vertical ? trigger.left : trigger.top
  const end = vertical ? trigger.right : trigger.bottom
  const extent = vertical ? overlay.width : overlay.height
  const limit = vertical ? input.viewportWidth : input.viewportHeight

  const align = input.align ?? 'center'
  let offset = (start + end) / 2 - extent / 2
  if (align === 'start') offset = start
  else if (align === 'end') offset = end - extent

  return clamp(offset, VIEWPORT_MARGIN, limit - extent - VIEWPORT_MARGIN)
}

/**
 * 算出内容自适应尺寸的浮层坐标：主轴按剩余空间翻转，自由轴按 align 贴边后夹进视口。
 * @param input 触发器矩形、浮层实测尺寸、视口尺寸与首选方向
 */
export function computeAnchoredPosition(
  input: AnchoredPositionInput,
): AnchoredPositionResult {
  const side = resolveSide(input)
  const vertical = isVertical(side)
  const main = mainAxis(input, side)
  const cross = crossAxis(input, side)
  const { trigger, overlay } = input

  const center = vertical
    ? (trigger.left + trigger.right) / 2
    : (trigger.top + trigger.bottom) / 2
  const extent = vertical ? overlay.width : overlay.height

  return {
    side,
    style: {
      position: 'fixed',
      top: `${vertical ? main : cross}px`,
      left: `${vertical ? cross : main}px`,
    },
    arrowOffset: clamp(
      center - cross,
      ARROW_INSET,
      Math.max(ARROW_INSET, extent - ARROW_INSET),
    ),
  }
}

/** 内容自适应浮层测量输入。 */
export interface AnchoredMeasureInput {
  trigger: HTMLElement | null
  overlay: HTMLElement | null
  side: DtOverlaySide
  align?: DtOverlayAlign
  gutter?: number
}

/**
 * 测量触发器与浮层并计算定位、箭头偏移与层级结果；触发器未挂载时返回 null。
 * @param input 测量输入参数
 */
export function measureAnchored(
  input: AnchoredMeasureInput,
): AnchoredPositionResult | null {
  const rect = input.trigger?.getBoundingClientRect()
  if (rect === undefined) return null
  const placed = computeAnchoredPosition({
    trigger: rect,
    overlay: {
      width: input.overlay?.offsetWidth ?? 0,
      height: input.overlay?.offsetHeight ?? 0,
    },
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    side: input.side,
    ...(input.align === undefined ? {} : { align: input.align }),
    ...(input.gutter === undefined ? {} : { gutter: input.gutter }),
  })
  return {
    ...placed,
    style: {
      ...placed.style,
      zIndex: String(resolveOverlayZIndex(input.trigger)),
    },
  }
}
