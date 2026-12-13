/** @fileoverview 数据表按文档行列请求只读依据，宿主负责核权和查询。 */
export const TABLE_EVIDENCE = 'dt.tableEvidence'
export interface TableEvidence {
  nodeId: string
  name: string
  cells: { fieldKey: string; label: string; text: string }[]
  clear: () => void
}
