/** @fileoverview 管理空调原始数据页在表格与折线视图之间的切换偏好。 */
import { ref, watch, type Ref } from 'vue'

const STORAGE_KEY = 'dt.view-mode.hvac-ac-data' // 视图偏好存储键

export const AC_DATA_VIEWS = ['table', 'chart'] as const // 支持的视图模式
/** 空调原始数据页视图模式。 */
export type AcDataView = (typeof AC_DATA_VIEWS)[number]

/**
 * 判断给定值是否为合法的视图模式。
 * @param value 待校验的值
 */
function isView(value: string | null): value is AcDataView {
  return value === 'table' || value === 'chart'
}

/** 读取已保存的视图模式偏好，不可用时回退到表格视图。 */
function read(): AcDataView {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    return isView(raw) ? raw : 'table'
  } catch {
    return 'table'
  }
}

/** 创建并同步空调原始数据页的视图模式状态。 */
export function useAcDataView(): Ref<AcDataView> {
  const view = ref<AcDataView>(read())
  watch(view, (next) => {
    try {
      localStorage.setItem(STORAGE_KEY, next)
      // eslint-disable-next-line no-empty
    } catch {}
  })
  return view
}
