/** @fileoverview 点位运行状态筛选的可选项定义。 */
import type { CollectPointStatus } from '@dt/contracts'

// 点位运行状态筛选选项
export const POINT_STATUS_OPTIONS = [
  { value: 'all', label: '全部状态' },
  { value: 'abnormal', label: '全部异常' },
  { value: 'waiting', label: '等待数据' },
  { value: 'stale', label: '数据陈旧' },
  { value: 'good', label: '正常' },
] satisfies readonly { value: CollectPointStatus; label: string }[]
