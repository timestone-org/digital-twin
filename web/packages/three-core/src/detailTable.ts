/** @fileoverview 将已绑定的详情字段装入测点表格，保留字段节点的实时刷新能力。 */
import type { PanelFieldView } from './panelCard'

/**
 * 构建展示部件测点及实时值的表格元素。
 * @param fields 已绑定的面板字段视图列表
 */
export function buildDetailTable(
  fields: readonly PanelFieldView[],
): HTMLTableElement {
  const table = document.createElement('table')
  table.className = 'twin-detail-table'
  table.setAttribute('aria-label', '部件测点')
  const head = table.createTHead().insertRow()
  for (const name of ['参数', '实时值']) {
    const th = document.createElement('th')
    th.scope = 'col'
    th.textContent = name
    head.append(th)
  }
  const body = table.createTBody()
  for (const field of fields) {
    const row = body.insertRow()
    const th = document.createElement('th')
    th.scope = 'row'
    const label = field.row.querySelector('.twin-panel__label')
    th.textContent = label?.textContent || field.field.label || field.field.key
    label?.remove()
    row.append(th)
    row.insertCell().append(field.row)
  }
  return table
}
