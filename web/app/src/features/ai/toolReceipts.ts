/** @fileoverview 区分可信执行回执失败、回执不可用错误与本地已拒绝写入结果。 */
import type { AssistantToolResult } from '@dt/contracts'

/** 可信执行端返回的实际失败或拒绝结果。 */
export class ActualToolReceiptError extends Error {
  /**
   * 创建实际回执错误。
   * @param result 工具执行回执
   */
  constructor(readonly result: AssistantToolResult) {
    super(result.error ?? '工具执行失败')
    this.name = 'ActualToolReceiptError'
  }
}

/** 尚未取得工具实际执行回执时抛出的错误。 */
export class ToolReceiptUnavailableError extends Error {
  /**
   * 创建回执不可用错误。
   * @param message 错误提示信息
   */
  constructor(message: string) {
    super(message)
    this.name = 'ToolReceiptUnavailableError'
  }
}

/** 本地确认已拒绝写入且收到实际回执的结果包装。 */
export class CancelledToolReceipt {
  /**
   * 创建已取消的工具回执包装。
   * @param output 拒绝回执产出数据
   */
  constructor(readonly output: unknown) {}
}
