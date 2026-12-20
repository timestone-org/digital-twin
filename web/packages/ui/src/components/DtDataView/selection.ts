/** @fileoverview 数据视图由调用方持有的多选配置。 */
/** 数据视图多选状态与文案配置。 */
export interface DtDataViewSelection<TRow extends { id: string }> {
  selectedIds: readonly string[]
  disabled?: boolean | undefined
  selectAllLabel?: string | undefined
  rowLabel?: ((row: TRow) => string) | undefined
}
