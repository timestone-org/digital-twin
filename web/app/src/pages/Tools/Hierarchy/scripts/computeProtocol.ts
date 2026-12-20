/** @fileoverview 层级图绘图、排布与表格任务的消息契约。 */
import type { Drawing, GraphDocument, Issue } from './types'
/** 绘图与文档处理任务的请求载荷。 */
export type ComputeRequest =
  | { action: 'draw' | 'arrange' | 'excel-export'; document: GraphDocument }
  | { action: 'excel-import'; buffer: ArrayBuffer }
/** 任务执行成功后的结果载荷。 */
export type ComputeResult =
  | { kind: 'drawing'; drawing: Drawing }
  | { kind: 'document'; document: GraphDocument }
  | { kind: 'xlsx'; buffer: Uint8Array<ArrayBuffer> }
/** 绘图与文档处理任务的响应信封。 */
export type ComputeResponse =
  | { ok: true; result: ComputeResult }
  | { ok: false; message: string; issues: Issue[] }
