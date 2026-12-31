/**
 * @fileoverview 画布指针手势状态机，统一管理平移、拖动、缩放、框选、连线与绘制手势生命周期。
 */
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import type { ComputedRef, ShallowRef } from 'vue'

import type { Pt } from '@dt/twin2d'

import type { Twin2dClientPoint } from './viewportOps'

export const TWIN_2D_GESTURE_SLOP_PX = 4 // 判定拖动的屏幕像素阈值

/** 画布手势类别。 */
export type Twin2dGestureKind =
  'pan' | 'move' | 'resize' | 'endpoint' | 'bend' | 'marquee' | 'link' | 'draw'

/** 手势结束原因，其中 interrupted 表示被中断但仍保留改动。 */
export type Twin2dGestureEnd = 'done' | 'cancelled' | 'interrupted'

/** 单帧手势状态数据。 */
export interface Twin2dGestureFrame {
  kind: Twin2dGestureKind
  from: Pt
  to: Pt
  /** 设计坐标位移。 */
  dx: number
  dy: number
  /** 屏幕坐标位移。 */
  clientDx: number
  clientDy: number
  /** 修饰键状态。 */
  alt: boolean
  shift: boolean
  additive: boolean
  /** 是否已超过拖动阈值。 */
  moved: boolean
}

/** 发起一次手势所需的参数与回调。 */
export interface Twin2dGestureSpec {
  kind: Twin2dGestureKind
  event: PointerEvent
  /** 手势移动回调。 */
  onMove: (frame: Twin2dGestureFrame) => void
  /** 手势结束回调。 */
  onEnd: (frame: Twin2dGestureFrame, end: Twin2dGestureEnd) => void
}

/** 画布手势状态机初始化选项。 */
export interface Twin2dPointerOptions {
  /** 将屏幕坐标换算为设计坐标。 */
  toDesign: (at: Twin2dClientPoint) => Pt | null
}

/** 画布指针手势状态机对外接口。 */
export interface Twin2dCanvasPointer {
  /** 当前手势类别及帧数据。 */
  kind: ComputedRef<Twin2dGestureKind | null>
  frame: ComputedRef<Twin2dGestureFrame | null>
  /** 启动一次新手势，起点不可换算时返回 false。 */
  start: (spec: Twin2dGestureSpec) => boolean
  /** 主动取消当前手势。 */
  cancel: () => void
}

/** 单次手势的运行时会话。 */
interface GestureSession {
  spec: Twin2dGestureSpec
  last: Twin2dGestureFrame
  listeners: AbortController
}

/** 指针状态机内部运行时状态。 */
interface PointerRuntime {
  options: Twin2dPointerOptions
  session: GestureSession | null
  frame: ShallowRef<Twin2dGestureFrame | null>
}

/**
 * 提取指针事件中的修饰键状态。
 * @param event 指针事件
 */
function modsOf(event: PointerEvent) {
  return {
    alt: event.altKey,
    shift: event.shiftKey,
    additive: event.ctrlKey || event.metaKey,
  }
}

/**
 * 构造手势起始帧。
 * @param spec 手势定义
 * @param from 起始设计坐标
 */
function firstFrame(spec: Twin2dGestureSpec, from: Pt): Twin2dGestureFrame {
  const zero = { dx: 0, dy: 0, clientDx: 0, clientDy: 0, moved: false }
  return { kind: spec.kind, from, to: from, ...zero, ...modsOf(spec.event) }
}

/**
 * 根据指针移动事件计算新的手势帧。
 * @param runtime 状态机运行时
 * @param session 当前手势会话
 * @param event 指针事件
 */
function frameOf(
  runtime: PointerRuntime,
  session: GestureSession,
  event: PointerEvent,
): Twin2dGestureFrame {
  const last = session.last
  const down = session.spec.event
  const to = runtime.options.toDesign(event) ?? last.to
  const clientDx = event.clientX - down.clientX
  const clientDy = event.clientY - down.clientY
  const slop = TWIN_2D_GESTURE_SLOP_PX
  return {
    ...modsOf(event),
    kind: last.kind,
    from: last.from,
    to,
    dx: to.x - last.from.x,
    dy: to.y - last.from.y,
    clientDx,
    clientDy,
    moved: last.moved || Math.abs(clientDx) > slop || Math.abs(clientDy) > slop,
  }
}

/**
 * 结束当前手势并触发一次收场回调。
 * @param runtime 状态机运行时
 * @param end 结束原因
 */
function finish(runtime: PointerRuntime, end: Twin2dGestureEnd): void {
  const session = runtime.session
  if (session === null) return
  session.listeners.abort()
  runtime.session = null
  runtime.frame.value = null
  session.spec.onEnd(session.last, end)
}

/**
 * 绑定全局指针事件监听以驱动手势生命周期。
 * @param runtime 状态机运行时
 * @param session 当前手势会话
 */
function listen(runtime: PointerRuntime, session: GestureSession): void {
  const { signal } = session.listeners
  /**
   * 处理指针移动并更新当前手势帧。
   * @param event 指针移动事件
   */
  const step = (event: PointerEvent): void => {
    session.last = frameOf(runtime, session, event)
    runtime.frame.value = session.last
    session.spec.onMove(session.last)
  }
  /**
   * 生成按指定原因结束手势的事件处理器。
   * @param end 结束原因
   */
  const close =
    (end: Twin2dGestureEnd) =>
    (event: PointerEvent): void => {
      session.last = frameOf(runtime, session, event)
      finish(runtime, end)
    }
  window.addEventListener('pointermove', step, { signal })
  window.addEventListener('pointerup', close('done'), { signal })
  window.addEventListener('pointercancel', close('cancelled'), { signal })
}

/**
 * 启动一次新手势，若已有进行中的手势则先中断结束。
 * @param runtime 状态机运行时
 * @param spec 手势定义
 */
function startGesture(
  runtime: PointerRuntime,
  spec: Twin2dGestureSpec,
): boolean {
  const from = runtime.options.toDesign(spec.event)
  if (from === null) return false
  finish(runtime, 'interrupted')
  const session: GestureSession = {
    spec,
    last: firstFrame(spec, from),
    listeners: new AbortController(),
  }
  runtime.session = session
  runtime.frame.value = session.last
  listen(runtime, session)
  return true
}

/**
 * 创建画布指针手势状态机组合式状态。
 * @param options 指针坐标与设计坐标的换算选项
 */
export function useCanvasPointer(
  options: Twin2dPointerOptions,
): Twin2dCanvasPointer {
  const runtime: PointerRuntime = {
    options,
    session: null,
    frame: shallowRef<Twin2dGestureFrame | null>(null),
  }

  onBeforeUnmount(() => finish(runtime, 'interrupted'))

  return {
    kind: computed(() => runtime.frame.value?.kind ?? null),
    frame: computed(() => runtime.frame.value),
    start: (spec) => startGesture(runtime, spec),
    cancel: () => finish(runtime, 'cancelled'),
  }
}
