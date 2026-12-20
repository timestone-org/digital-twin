/** @fileoverview 应用壳注入给 AI 子系统的可选交互端口与访问入口。 */
import type { AssistantCapability, AssistantToolResult } from '@dt/contracts'

import type { AdvanceBody } from '@/api/assistant'

/** 推进对话回合的事件流函数类型。 */
export type AdvanceStream = (
  sessionId: string,
  body: AdvanceBody,
  signal?: AbortSignal,
) => AsyncGenerator<string>

/** AI 子系统依赖的可选外部交互端口集合。 */
export interface AiAssistantPorts {
  /** 探测当前部署的助手能力。 */
  probe?: () => Promise<AssistantCapability | null>
  /** 发起或推进一个助手对话回合。 */
  advance?: AdvanceStream
  /** 持久化客户端工具实际回执。 */
  saveReceipts?: (
    sessionId: string,
    results: readonly AssistantToolResult[],
  ) => Promise<void>
}

let installed: AiAssistantPorts | null = null

/**
 * 注册 AI 子系统交互端口。
 * @param ports 待注册的端口集合
 */
export function setAiPorts(ports: AiAssistantPorts): void {
  installed = ports
}

/** 获取已注册的 AI 交互端口；未注册时返回 null。 */
export function aiPorts(): AiAssistantPorts | null {
  return installed
}

/** 判断 AI 交互端口是否已装配。 */
export function isAiInstalled(): boolean {
  return installed !== null
}

/** 重置已注册的交互端口（仅用于测试）。 */
export function __resetAiPorts(): void {
  installed = null
}
