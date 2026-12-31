/** @fileoverview 数据表只读依据请求的注入键与上下文契约定义。 */
export const TABLE_EVIDENCE = 'dt.tableEvidence' // 数据表只读依据依赖注入键
/** 数据表只读依据请求上下文。 */
export interface TableEvidence {
  nodeId: string
  name: string
  cells: { fieldKey: string; label: string; text: string }[]
  clear: () => void
}
