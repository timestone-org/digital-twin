/** @fileoverview 框选手势控制器，负责响应 Shift 拖拽并绘制屏幕选择框。 */
import { rectFromPoints, type ScreenRect } from './marqueeSelect'

const MIN_DRAG_PX = 4 // 判定为有效框选的最小拖拽像素阈值

/** 框选手势的配置选项。 */
export interface MarqueeGestureOptions {
  /** 获取挂载选择框的宿主容器元素。 */
  host: () => HTMLElement | null
  /** 拖拽结束且满足最小尺寸时触发的回调。 */
  onFinish: (rect: ScreenRect) => void
}

/** 框选手势处理器，管理选择框展示与指针交互状态。 */
export class MarqueeGesture {
  private readonly options: MarqueeGestureOptions
  private element: HTMLDivElement | null = null
  private startX = 0
  private startY = 0
  private active = false

  /**
   * 创建框选手势控制器。
   * @param options 宿主元素与框选完成回调配置
   */
  constructor(options: MarqueeGestureOptions) {
    this.options = options
  }

  /** 当前是否处于框选拖拽状态。 */
  get isActive(): boolean {
    return this.active
  }

  /**
   * 处理指针按下事件，满足条件时接管并开启框选。
   * @param event 指针按下事件
   */
  down(event: PointerEvent): boolean {
    if (!event.shiftKey || event.button !== 0) return false
    this.startX = event.clientX
    this.startY = event.clientY
    this.active = true
    return true
  }

  /**
   * 处理指针移动事件并更新选择框位置与尺寸。
   * @param event 指针移动事件
   */
  move(event: PointerEvent): void {
    if (!this.active) return
    const rect = rectFromPoints(
      this.startX,
      this.startY,
      event.clientX,
      event.clientY,
    )
    if (rect.width < MIN_DRAG_PX && rect.height < MIN_DRAG_PX) return
    this.paint(rect)
  }

  /**
   * 处理指针抬起事件，结束框选并在满足阈值时通知宿主。
   * @param event 指针抬起事件
   */
  up(event: PointerEvent): boolean {
    if (!this.active) return false
    this.active = false
    this.clear()
    const rect = rectFromPoints(
      this.startX,
      this.startY,
      event.clientX,
      event.clientY,
    )
    if (rect.width < MIN_DRAG_PX || rect.height < MIN_DRAG_PX) return false
    this.options.onFinish(rect)
    return true
  }

  /** 取消当前框选并移除选择框。 */
  cancel(): void {
    this.active = false
    this.clear()
  }

  /** 销毁手势控制器并清理选择框元素。 */
  dispose(): void {
    this.cancel()
  }

  /**
   * 根据屏幕矩形绘制或更新选择框样式。
   * @param rect 屏幕坐标系下的框选矩形
   */
  private paint(rect: ScreenRect): void {
    const host = this.options.host()
    if (host === null) return
    const box = this.element ?? this.create(host)
    const origin = host.getBoundingClientRect()
    box.style.left = `${rect.left - origin.left}px`
    box.style.top = `${rect.top - origin.top}px`
    box.style.width = `${rect.width}px`
    box.style.height = `${rect.height}px`
    box.style.display = 'block'
  }

  /**
   * 在宿主容器内创建选择框元素。
   * @param host 宿主容器元素
   */
  private create(host: HTMLElement): HTMLDivElement {
    const box = document.createElement('div')
    box.className = 'twin-marquee'
    box.dataset.test = 'twin-marquee'
    box.style.position = 'absolute'
    box.style.pointerEvents = 'none'
    box.style.border = '1px solid var(--accent-primary)'
    box.style.background =
      'color-mix(in srgb, var(--accent-primary) 12%, transparent)'
    box.style.borderRadius = 'var(--radius-sm)'
    box.style.zIndex = '5'
    host.append(box)
    this.element = box
    return box
  }

  /** 移除当前选择框元素并清空引用。 */
  private clear(): void {
    this.element?.remove()
    this.element = null
  }
}
