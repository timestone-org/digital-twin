/**
 * @fileoverview 画布视口的样式计算、坐标换算、缩放锚定与平移/空格键态管理。
 */
import { nextTick, type ComputedRef, type CSSProperties, type Ref } from 'vue'

import type { DesignSize, ModuleRect } from '@dt/runtime'

import {
  gridGuide,
  type EditorGridConfig,
  type SnapConfig,
} from '@/features/dashboard/canvasSnap'
import {
  anchorScroll,
  wheelZoom,
  type CanvasZoom,
} from '@/features/dashboard/canvasZoom'
import { isFormFocused } from './isFormFocused'

/** client 坐标，鼠标事件与拖放事件共用。 */
export interface ClientPoint {
  clientX: number
  clientY: number
}

/** 画布视口控制器的配置选项。 */
export interface CanvasViewportOptions {
  design: () => DesignSize
  zoom: () => CanvasZoom
  /** ⌘滚轮缩放：受控上抛，父层不接就不缩放。 */
  onZoom: (zoom: number) => void
}

/** 画布视口控制器暴露的响应式状态与操作接口。 */
export interface CanvasViewportView {
  viewportRef: Ref<HTMLElement | null>
  stageRef: Ref<HTMLElement | null>
  /** 适应窗口倍率，工具栏显示用。 */
  fitScale: ComputedRef<number>
  /** 生效倍率：用户没定倍率时跟随适应窗口。 */
  effScale: ComputedRef<number>
  stageStyle: ComputedRef<CSSProperties>
  wrapStyle: ComputedRef<CSSProperties>
  /** 空格按住 = 平移模式。 */
  isPanMode: ComputedRef<boolean>
  pointerDesign: (at: ClientPoint) => { x: number; y: number } | null
  onWheel: (event: WheelEvent) => void
  /** 空格或中键起手的平移；接管了这次指针就返回真。 */
  startPan: (event: PointerEvent) => boolean
  centerOn: (rect: ModuleRect) => void
  stop: () => void
}

/**
 * 生成舞台本体的缩放定位样式。
 * @param design 画布设计尺寸
 * @param scale 生效缩放倍率
 */
export function stageStyleOf(design: DesignSize, scale: number): CSSProperties {
  return {
    width: `${design.width}px`,
    height: `${design.height}px`,
    transform: `scale(${scale})`,
  }
}

/**
 * 生成舞台外层占位框的尺寸样式。
 * @param design 画布设计尺寸
 * @param scale 生效缩放倍率
 */
export function wrapStyleOf(design: DesignSize, scale: number): CSSProperties {
  return {
    width: `${design.width * scale}px`,
    height: `${design.height * scale}px`,
  }
}

/**
 * 生成设计坐标系内矩形的绝对定位样式；传入 null 时返回零尺寸。
 * @param rect 目标矩形或 null
 */
export function rectStyleOf(rect: ModuleRect | null): CSSProperties {
  return {
    left: `${rect?.left ?? 0}px`,
    top: `${rect?.top ?? 0}px`,
    width: `${rect?.width ?? 0}px`,
    height: `${rect?.height ?? 0}px`,
  }
}

const GRID_MIN_PERIOD_PX = 4 // 栅格导引线最小周期（设计像素）

/**
 * 生成按当前缩放倍率折算线宽的栅格导引背景样式。
 * @param design 画布设计尺寸
 * @param grid 编辑器栅格配置
 * @param snap 吸附配置
 * @param scale 舞台生效缩放倍率
 */
export function gridBackgroundStyle(
  design: DesignSize,
  grid: EditorGridConfig,
  snap: SnapConfig,
  scale = 1,
): CSSProperties {
  const guide = gridGuide(design, grid, snap)
  if (
    !snap.enabled ||
    guide.colPeriod < GRID_MIN_PERIOD_PX ||
    guide.rowPeriod < GRID_MIN_PERIOD_PX
  ) {
    return {}
  }
  const width = scale > 0 ? 1 / scale : 1
  const px = `${String(Math.round(width * 100) / 100)}px`
  const line = `var(--border-subtle) 0 ${px}`
  return {
    backgroundImage:
      `repeating-linear-gradient(to right, ${line}, transparent ${px} ${guide.colPeriod}px), ` +
      `repeating-linear-gradient(to bottom, ${line}, transparent ${px} ${guide.rowPeriod}px)`,
    backgroundPosition: `${guide.offsetX}px ${guide.offsetY}px`,
  }
}

/**
 * 将屏幕指针坐标换算为相对舞台原点的设计坐标。
 * @param stage 舞台左上角屏幕坐标
 * @param client 指针屏幕坐标
 * @param scale 生效缩放倍率
 */
export function designPointAt(
  stage: { left: number; top: number },
  client: ClientPoint,
  scale: number,
): { x: number; y: number } {
  const divisor = scale > 0 ? scale : 1
  return {
    x: (client.clientX - stage.left) / divisor,
    y: (client.clientY - stage.top) / divisor,
  }
}

/**
 * 缩放或居中之后把某个设计坐标推回指定的屏幕位置。
 * @param input 视口与舞台元素、要钉住的设计坐标、生效倍率与目标屏幕位置
 */
export function scrollAnchored(input: {
  viewport: HTMLElement
  stage: HTMLElement
  at: { x: number; y: number }
  scale: number
  clientX: number
  clientY: number
}): void {
  const rect = input.stage.getBoundingClientRect()
  const { viewport, at, scale } = input
  viewport.scrollLeft = anchorScroll(
    viewport.scrollLeft,
    rect.left,
    at.x,
    scale,
    input.clientX,
  )
  viewport.scrollTop = anchorScroll(
    viewport.scrollTop,
    rect.top,
    at.y,
    scale,
    input.clientY,
  )
}

/**
 * 启动随指针拖拽滚动的视口平移过程。
 * @param element 可滚动视口元素
 * @param event 起始指针事件
 * @param controller 平移监听的中止控制器
 * @param onDone 平移结束后的回调
 */
export function panWithPointer(
  element: HTMLElement,
  event: PointerEvent,
  controller: AbortController,
  onDone: () => void,
): void {
  const origin = {
    clientX: event.clientX,
    clientY: event.clientY,
    left: element.scrollLeft,
    top: element.scrollTop,
  }
  const { signal } = controller
  window.addEventListener(
    'pointermove',
    (moved: PointerEvent) => {
      element.scrollLeft = origin.left - (moved.clientX - origin.clientX)
      element.scrollTop = origin.top - (moved.clientY - origin.clientY)
    },
    { signal },
  )
  /** 结束当前平移并释放监听。 */
  const end = (): void => {
    controller.abort()
    onDone()
  }
  window.addEventListener('pointerup', end, { signal })
  window.addEventListener('pointercancel', end, { signal })
}

/**
 * 监听全局空格键按住状态，失焦或页面失活时自动复位。
 * @param controller 监听生命周期的中止控制器
 * @param onChange 空格按住状态变化回调
 * @param isActive 可选的页面激活态判断函数
 */
export function listenSpaceKey(
  controller: AbortController,
  onChange: (isHeld: boolean) => void,
  isActive?: () => boolean,
): void {
  const { signal } = controller
  let isHeld = false
  /** 复位空格按住状态并通知外部。 */
  const release = (): void => {
    isHeld = false
    onChange(false)
  }
  window.addEventListener(
    'keydown',
    (event: KeyboardEvent) => {
      if (isActive?.() === false) {
        if (isHeld) release()
        return
      }
      if (event.code !== 'Space' || isFormFocused()) return
      event.preventDefault()
      if (event.repeat) return
      isHeld = true
      onChange(true)
    },
    { signal },
  )
  window.addEventListener(
    'keyup',
    (event: KeyboardEvent) => {
      if (event.code !== 'Space') return
      if (isActive?.() === false) {
        if (isHeld) release()
        return
      }
      if (isHeld) event.preventDefault()
      release()
    },
    { signal },
  )
  window.addEventListener('blur', release, { signal })
}

/** 视口的运行态：组合式函数只持有它，动作都是下面这几个函数。 */
export interface ViewportRuntime {
  options: CanvasViewportOptions
  viewportRef: Ref<HTMLElement | null>
  stageRef: Ref<HTMLElement | null>
  size: Ref<DesignSize>
  isSpaceHeld: Ref<boolean>
  effScale: ComputedRef<number>
  observer: ResizeObserver | null
  keys: AbortController | null
  pan: AbortController | null
  /** 页面处于前台且允许响应全局空格键时为真；缺省视为激活。 */
  isActive?: () => boolean
}

/**
 * 获取指针在画布设计坐标系中的位置；舞台未挂载时返回 null。
 * @param runtime 视口运行态
 * @param at 指针屏幕坐标
 */
export function pointerDesignOf(
  runtime: ViewportRuntime,
  at: ClientPoint,
): { x: number; y: number } | null {
  const stage = runtime.stageRef.value
  if (stage === null) return null
  return designPointAt(
    stage.getBoundingClientRect(),
    at,
    runtime.effScale.value,
  )
}

/**
 * 将指定设计坐标对齐到目标屏幕位置。
 * @param runtime 视口运行态
 * @param at 需锚定的设计坐标
 * @param to 目标屏幕坐标
 */
function anchorViewport(
  runtime: ViewportRuntime,
  at: { x: number; y: number },
  to: ClientPoint,
): void {
  const viewport = runtime.viewportRef.value
  const stage = runtime.stageRef.value
  if (viewport === null || stage === null) return
  const scale = runtime.effScale.value
  scrollAnchored({ viewport, stage, at, scale, ...to })
}

/**
 * 处理带修饰键的滚轮缩放并保持指针所指设计坐标稳定。
 * @param runtime 视口运行态
 * @param event 滚轮事件
 */
export function wheelZoomAt(runtime: ViewportRuntime, event: WheelEvent): void {
  if (!event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  const at = pointerDesignOf(runtime, event)
  runtime.options.onZoom(wheelZoom(runtime.effScale.value, event.deltaY))
  if (at === null) return
  const { clientX, clientY } = event
  void nextTick(() => anchorViewport(runtime, at, { clientX, clientY }))
}

/**
 * 在按住空格或中键按下时接管指针开始平移视口。
 * @param runtime 视口运行态
 * @param event 指针按下事件
 */
export function startPanning(
  runtime: ViewportRuntime,
  event: PointerEvent,
): boolean {
  const viewport = runtime.viewportRef.value
  if (viewport === null) return false
  if (!runtime.isSpaceHeld.value && event.button !== 1) return false
  runtime.pan?.abort()
  const controller = new AbortController()
  runtime.pan = controller
  panWithPointer(viewport, event, controller, () => {
    runtime.pan = null
  })
  return true
}

/**
 * 将指定设计矩形滚动至视口中央。
 * @param runtime 视口运行态
 * @param rect 目标设计矩形
 */
export function centerViewport(
  runtime: ViewportRuntime,
  rect: ModuleRect,
): void {
  const viewport = runtime.viewportRef.value
  if (viewport === null) return
  const view = viewport.getBoundingClientRect()
  anchorViewport(
    runtime,
    { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
    {
      clientX: view.left + view.width / 2,
      clientY: view.top + view.height / 2,
    },
  )
}

/**
 * 计算扣除内边距后的视口内容区尺寸。
 * @param element 画布视口元素
 */
export function viewportContentSize(element: HTMLElement): DesignSize {
  const style =
    typeof window === 'undefined' ? null : window.getComputedStyle(element)
  /**
   * 将像素字符串解析为有限数值，异常时返回 0。
   * @param value CSS 像素值字符串
   */
  const px = (value: string | undefined): number => {
    const parsed = Number.parseFloat(value ?? '')
    return Number.isFinite(parsed) ? parsed : 0
  }
  const padX = px(style?.paddingLeft) + px(style?.paddingRight)
  const padY = px(style?.paddingTop) + px(style?.paddingBottom)
  return {
    width: Math.max(0, element.clientWidth - padX),
    height: Math.max(0, element.clientHeight - padY),
  }
}

/**
 * 初始化视口尺寸监听与空格键状态跟踪。
 * @param runtime 视口运行态
 */
export function mountViewport(runtime: ViewportRuntime): void {
  const keys = new AbortController()
  runtime.keys = keys
  listenSpaceKey(
    keys,
    (held) => {
      runtime.isSpaceHeld.value = held
    },
    runtime.isActive,
  )
  const element = runtime.viewportRef.value
  if (element === null) return
  const observer = new ResizeObserver((entries) => {
    const rect = entries[0]?.contentRect
    if (rect !== undefined) {
      runtime.size.value = { width: rect.width, height: rect.height }
    }
  })
  observer.observe(element)
  runtime.observer = observer
  runtime.size.value = viewportContentSize(element)
}

/**
 * 卸载并清理视口尺寸观察与全部手势监听。
 * @param runtime 视口运行态
 */
export function stopViewport(runtime: ViewportRuntime): void {
  runtime.observer?.disconnect()
  runtime.observer = null
  runtime.keys?.abort()
  runtime.keys = null
  runtime.pan?.abort()
  runtime.pan = null
}
