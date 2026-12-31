/** @fileoverview 点位表列定义生成与基于容器宽度的响应式列布局。 */
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import type { DtDataColumn } from '@dt/contracts'

const MIN_WIDTH = { narrow: 39, medium: 70, wide: 83 } as const // 各布局档位最小宽度（rem）
/** 点位表可用宽度档位。 */
type TableWidth = keyof typeof MIN_WIDTH

/**
 * 按管理权限与可用宽度档位生成点位表列配置。
 * @param canManage 是否具备点位管理权限
 * @param layout 可用宽度对应的布局档位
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
    { key: 'code', label: '编码', width: '13rem' },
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

/** 监听点位表容器宽度并返回当前响应式列布局状态。 */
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
