/**
 * @fileoverview 点位表的列配置。
 * 「选择」列只在有改点位权限时出现：多选通向的批量开关记录历史与批量删除
 * 都要写权限，只读账号勾一堆点位却什么都做不了，反而会以为批量条没加载出来。
 */
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import type { DtDataColumn } from '@dt/contracts'

const MIN_WIDTH = { narrow: 39, medium: 70, wide: 83 } as const
type TableWidth = keyof typeof MIN_WIDTH

/**
 * 按权限拼出列配置。
 *
 * ⚠ 完整布局只有「寻址串」一列不写宽度，这是有意的：表格开着 `fixedLayout`，没写宽度
 * 的列平分剩余空间，只留它一列不写，剩余空间就全归它。寻址串是这张表里唯一
 * 长到读不完的字段（`ns=2;s=DLS01.IFIX.Server.Tags.Analog Input.….Value.F_CV`
 * 要 556px 才摆得下），给固定宽度等于永远截在同一个位置。
 * ⚠ 再给任何一列去掉宽度，寻址串就要跟它对半分——这条约束由
 * tests/pages/Collect/nodeTableColumns.test.ts 守着。
 * @param layout 实际可用宽度对应的布局
 * @param canManage 有没有改点位的权限
 */
export function nodeTableColumns(
  canManage: boolean,
  layout: TableWidth = 'wide',
): readonly DtDataColumn[] {
  const columns: DtDataColumn[] = [
    ...(canManage
      ? [{ key: 'select', label: '', width: '2.5rem' } satisfies DtDataColumn]
      : []),
    {
      key: 'name',
      label: '名称',
      width: layout === 'medium' ? '11rem' : '16rem',
      card: 'title',
    },
    // 13rem 是量出来的：`K01_START_TIME_FORECAST` 这类 23 字符编码在 12rem 上
    // 还差 8px，会被徽标截掉尾巴
    { key: 'code', label: '编码', width: '13rem' },
    // 实时值排在寻址串前面：窄屏横滚时先露出来的该是「现在是多少」，
    // 寻址串是这张表最长的一列，放后面被截也不影响认点位
    { key: 'value', label: '实时值', width: '9rem', card: 'meta' },
    { key: 'unit', label: '单位', width: '3.5rem' },
    { key: 'type', label: '类型', width: '4.5rem' },
    { key: 'archive', label: '记录历史', width: '5rem' },
    { key: 'address', label: '寻址串' },
    {
      key: 'actions',
      label: '操作',
      align: 'right',
      width: '9rem',
      card: 'actions',
    },
  ]
  if (layout === 'wide') return columns
  if (layout === 'medium')
    return columns.filter(
      (column) => column.key !== 'unit' && column.key !== 'type',
    )
  return columns
    .filter(
      (column) => !['code', 'unit', 'type', 'address'].includes(column.key),
    )
    .map((column) => {
      if (column.key === 'name')
        return { key: 'name', label: '名称', card: 'title' }
      return column.key === 'value' ? { ...column, width: '13rem' } : column
    })
}

/** 监听分隔栏内的实际可用宽度，调整列布局。 */
export function useCompactPointTable() {
  const tableArea = ref<HTMLElement | null>(null)
  const layout = ref<TableWidth>('wide')
  const minWidth = computed(() => MIN_WIDTH[layout.value] + 'rem')
  let observer: ResizeObserver | undefined
  onMounted(() => {
    if (!tableArea.value || typeof ResizeObserver === 'undefined') return
    observer = new ResizeObserver(([entry]) => {
      if (!entry) return
      const rem =
        entry.contentRect.width /
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)
      layout.value =
        rem >= MIN_WIDTH.wide
          ? 'wide'
          : rem >= MIN_WIDTH.medium
            ? 'medium'
            : 'narrow'
    })
    observer.observe(tableArea.value)
  })
  onBeforeUnmount(() => observer?.disconnect())
  return { tableArea, layout, minWidth }
}
