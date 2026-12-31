/** @fileoverview 管理当前活动页面的助手工作面注册与客户端工具分发。 */
import type { AssistantSurfaceKind, AssistantToolCall } from '@dt/contracts'

/** 工作面提供的上下文摘要快照。 */
export type SurfaceSnapshot = Record<string, unknown>

export const PAGED_POINT_VALUES = 'capability.dashboard.read_values.v2' // 分页点位读值能力标识

/** 单个页面注册给助手的工作面定义。 */
export interface AiSurface {
  kind: AssistantSurfaceKind
  /** 页面展示名称。 */
  label: string
  /** 获取当前页面的上下文摘要快照。 */
  snapshot: () => SurfaceSnapshot
  /** 当前页面支持的客户端工具名列表。 */
  tools: readonly string[]
  /** 当前页面支持的协议能力标识列表。 */
  capabilities?: readonly string[]
  /** 执行指定的客户端工具调用。 */
  run: (call: AssistantToolCall) => Promise<unknown>
}

/** 当前工作面不支持目标工具时抛出的错误。 */
export class UnsupportedTool extends Error {
  /**
   * 创建不支持工具的错误实例。
   * @param name 工具名称
   */
  constructor(name: string) {
    super(`当前页面没有实现 ${name}`)
    this.name = 'UnsupportedTool'
  }
}

let current: AiSurface | null = null

/**
 * 注册当前活动工作面。
 * @param surface 待注册的工作面定义
 */
export function setSurface(surface: AiSurface): void {
  current = surface
}

/**
 * 注销匹配的当前工作面。
 * @param surface 工作面实例或类型标识
 */
export function clearSurface(surface: AiSurface | AssistantSurfaceKind): void {
  if (
    typeof surface === 'string'
      ? current?.kind === surface
      : current === surface
  ) {
    current = null
  }
}

/** 获取当前活动工作面；未注册时返回 null。 */
export function activeSurface(): AiSurface | null {
  return current
}

/**
 * 在当前活动工作面上执行客户端工具调用；无工作面或不支持时抛出异常。
 * @param call 待执行的工具调用
 */
export async function runClientTool(call: AssistantToolCall): Promise<unknown> {
  const surface = current
  if (surface === null) throw new UnsupportedTool(call.name)
  if (!surface.tools.includes(call.name)) throw new UnsupportedTool(call.name)
  return surface.run(call)
}

/** 重置当前活动工作面（仅用于测试）。 */
export function __resetSurfaces(): void {
  current = null
}
