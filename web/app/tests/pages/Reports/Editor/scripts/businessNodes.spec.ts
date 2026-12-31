/** @fileoverview 业务节点独立配置、键盘入口和序列化保留。 */
import { Editor, Node } from '@tiptap/core'
import { expect, it } from 'vitest'
import { documentFrom } from '@/pages/Reports/scripts/reportDocument'
import {
  businessExtensions,
  createBusinessExtensions,
} from '@/pages/Reports/Editor/scripts/businessNodes'

/** 验证同名数值节点仅修改当前触发的实例且只读状态下禁止编辑。 */
it('同名数值只修改点击的实例，只读时不能编辑', () => {
  const host = document.createElement('div')
  const editor = new Editor({
    element: host,
    extensions: [
      Node.create({ name: 'doc', topNode: true, content: 'paragraph+' }),
      Node.create({
        name: 'paragraph',
        content: 'inline*',
        group: 'block',
        renderHTML: () => ['p', 0],
      }),
      Node.create({ name: 'text', group: 'inline' }),
      ...businessExtensions,
    ],
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'metricRef', attrs: { expr: '{温度}', unit: '℃' } },
            { type: 'metricRef', attrs: { expr: '{温度}', unit: '℃' } },
          ],
        },
      ],
    },
  })
  try {
    let received: unknown
    host.addEventListener('report-node-edit', (event) => {
      if (!(event instanceof CustomEvent)) return
      const detail = event.detail as {
        node: { attrs: Record<string, unknown> }
        apply: (attrs: Record<string, unknown>) => boolean
      }
      received = detail.node
      expect(detail.apply({ ...detail.node.attrs, precision: 4 })).toBe(true)
    })
    host
      .querySelectorAll('.report-data-node')[1]
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      )
    expect(received).toMatchObject({
      type: 'metricRef',
      attrs: { expr: '{温度}' },
    })
    const paragraph = documentFrom(editor.getJSON()).content?.[0]
    expect(
      paragraph?.content?.map((node) => node.attrs?.['precision']),
    ).toEqual([2, 4])
    expect(editor.getHTML()).toContain('data-report-unit')
    editor.setEditable(false)
    received = undefined
    host
      .querySelector('.report-data-node')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    expect(received).toBeUndefined()
  } finally {
    editor.destroy()
  }
})

/** 验证表格与图表占位骨架渲染汇总行、窄纸面提示、多序列折叠及默认行数上限。 */
it('表格与图表占位骨架渲染汇总行、窄纸面拥挤提示与超多序列折叠标签', () => {
  const host = document.createElement('div')
  const columns = [
    { key: 'shop', name: '车间', dataType: 'text' as const },
    { key: 'ok', name: '达标', dataType: 'boolean' as const },
    { key: 'c1', name: '用电量', dataType: 'number' as const },
    { key: 'c2', name: '用水量', dataType: 'number' as const },
    { key: 'c3', name: '用气量', dataType: 'number' as const },
    { key: 'c4', name: '蒸汽', dataType: 'number' as const },
    { key: 'c5', name: '冷量', dataType: 'number' as const },
    { key: 'c6', name: '碳排', dataType: 'number' as const },
  ]
  const extensions = createBusinessExtensions(null, {
    page: () => ({ size: 'A4', orientation: 'portrait' }),
    columnsOf: (source) => (source === 'api:energy' ? columns : []),
    labelOf: (source) => (source === 'api:energy' ? 'API · 能耗' : source),
  })
  const editor = new Editor({
    element: host,
    extensions: [
      Node.create({ name: 'doc', topNode: true, content: 'block+' }),
      Node.create({
        name: 'paragraph',
        content: 'inline*',
        group: 'block',
        renderHTML: () => ['p', 0],
      }),
      Node.create({ name: 'text', group: 'inline' }),
      ...extensions,
    ],
    content: {
      type: 'doc',
      content: [
        {
          type: 'dsTable',
          attrs: {
            title: '多列能耗明细',
            table: 'api:energy',
            keys: ['shop', 'ok', 'c1', 'c2', 'c3', 'c4', 'c5', 'c6'],
            summary: 'sum',
            is_time_shown: true,
          },
        },
        {
          type: 'dsChart',
          attrs: {
            title: '多序列趋势',
            kind: 'bar',
            series: [
              { table: 'api:energy', key: 'c1', name: '自定义用电' },
              { table: 'api:energy', key: 'c2' },
              { table: 'api:energy', key: 'c3' },
              { table: 'api:energy', key: 'c4' },
              { table: 'api:energy', key: 'c5' },
              { table: 'api:energy', key: 'c6' },
              { table: 'other', key: 'extra_metric' },
            ],
          },
        },
      ],
    },
  })
  try {
    expect(host.textContent).toContain('API · 能耗')
    expect(host.textContent).toContain('示例文本 A')
    expect(host.textContent).toContain('是')
    expect(
      host.querySelector('.report-skeleton-summary-row')?.textContent,
    ).toContain('合计')
    expect(host.querySelector('.report-node-warning')?.textContent).toContain(
      '在当前纸张方向下可能偏窄',
    )
    expect(host.textContent).toContain('柱状图 · 7 条序列')
    expect(host.textContent).toContain('自定义用电')
    expect(host.textContent).toContain('用水量')
    expect(host.textContent).toContain('+1')
    const blocks = documentFrom(editor.getJSON()).content ?? []
    expect(blocks[0]?.attrs?.['limit']).toBe(100)
    expect(blocks[1]?.attrs?.['limit']).toBe(100)
  } finally {
    editor.destroy()
  }
})
