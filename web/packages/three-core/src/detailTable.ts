/** @fileoverview 将已绑定的详情字段装入大屏表格；行内数值、单位和状态仍由信息牌渲染器刷新。 */
import type { PanelFieldView } from './panelCard'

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
