/** @fileoverview 自定义卡片结构栏列表项的数据结构定义。 */
/** 结构栏中的单行展示数据。 */
export interface StructureRow {
  key: string
  /** 行显示名称。 */
  label: string
  /** 行辅助说明，为空时不展示。 */
  note: string
  icon: string
}
