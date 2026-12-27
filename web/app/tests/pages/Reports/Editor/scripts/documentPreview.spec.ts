/** @fileoverview 正文内的试算结果：路径与后端同口径、改过的节点不显示旧值、按 Word 版式渲染。 */
import { Editor, Node } from '@tiptap/core'
import { flushPromises } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import type { ReportDocument } from '@dt/contracts'
import { createBusinessExtensions } from '@/pages/Reports/Editor/scripts/businessNodes'
import {
  createPreviewStore,
  nodeSignature,
  previewSignatures,
  previewValue,
} from '@/pages/Reports/Editor/scripts/documentPreview'
import { documentFrom } from '@/pages/Reports/scripts/reportDocument'

const chart = vi.hoisted(() => ({
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
}))
vi.mock('echarts', () => ({ init: vi.fn(() => chart) }))

const editors: Editor[] = []
afterEach(() => {
  editors.splice(0).forEach((editor) => editor.destroy())
  vi.clearAllMocks()
})

// 含指标引用、数据表格与图表的示例报告文档。
const DOC = {
  type: 'doc',
  content: [
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: '本期能耗：' },
        { type: 'metricRef', attrs: { expr: '{能耗}', unit: 'kWh' } },
      ],
    },
    { type: 'dsTable', attrs: { title: '明细', table: 'energy', keys: ['e'] } },
    { type: 'dsChart', attrs: { title: '趋势', series: [] } },
  ],
}

/**
 * 挂载包含业务节点扩展与试算结果存储的测试编辑器。
 * @param store 试算结果存储实例。
 */
function mountEditor(store = createPreviewStore()) {
  const host = document.createElement('div')
  document.body.appendChild(host)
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
      ...createBusinessExtensions(store),
    ],
    content: DOC,
  })
  editors.push(editor)
  return { host, editor, store }
}

/**
 * 读取编辑器当前文档对象。
 * @param editor 编辑器实例。
 */
function current(editor: Editor): ReportDocument {
  return documentFrom(editor.getJSON())
}

/** 验证试算签名路径仅采集业务节点并与后端节点路径规则一致。 */
it('路径与后端 walk_nodes 同口径，只收业务节点', () => {
  const { editor } = mountEditor()
  expect(Object.keys(previewSignatures(current(editor)))).toEqual([
    'content.0.content.1',
    'content.1',
    'content.2',
  ])
})

/** 验证节点指纹不受属性顺序影响且属性变更后不再命中旧试算值。 */
it('指纹不受属性书写顺序影响，属性一改就取不到旧值', () => {
  const preview = {
    period: '2026-09',
    nodes: { 'content.1': { kind: 'dsTable' } },
    signatures: { 'content.1': nodeSignature('dsTable', { a: 1, b: 2 }) },
  }
  expect(
    previewValue(
      preview,
      'content.1',
      nodeSignature('dsTable', { b: 2, a: 1 }),
    ),
  ).toEqual({ kind: 'dsTable' })
  expect(
    previewValue(preview, 'content.1', nodeSignature('dsTable', { a: 9 })),
  ).toBeNull()
  expect(previewValue(null, 'content.1', '')).toBeNull()
})

/**
 * 断言试算结果按 Word 版式渲染数值、表格与图表。
 * @param host 编辑器挂载容器元素。
 */
function expectWordLayout(host: HTMLElement): void {
  const value = host.querySelector('[data-report-node="metricRef"]')
  expect(value?.textContent).toBe('123.45 kWh')
  expect(value?.classList.contains('report-data-node--value')).toBe(true)
  const table = host.querySelector('[data-report-node="dsTable"]')
  expect(table?.querySelector('.report-node-caption')?.textContent).toBe('明细')
  expect(
    [...(table?.querySelectorAll('th') ?? [])].map((th) => th.textContent),
  ).toEqual(['时间', '电量'])
  expect(table?.querySelector('td.is-number')?.textContent).toBe('12.5')
  expect(chart.setOption).toHaveBeenCalledWith(
    expect.objectContaining({ color: expect.arrayContaining(['#35618D']) }),
  )
}

/** 验证试算后正文按 Word 版式展示结果并在修改配置后回退为占位骨架。 */
it('试算后正文按 Word 版式显示数值、表格和图表，改配置后回到高保真骨架占位', async () => {
  const { host, editor, store } = mountEditor()
  expect(host.textContent).toContain('{能耗}kWh')
  expect(host.textContent).toContain('数据表格')
  expect(host.textContent).toContain('点击配置')
  store.set({
    period: '2026-09',
    signatures: previewSignatures(current(editor)),
    nodes: {
      'content.0.content.1': { kind: 'metricRef', text: '123.45 kWh' },
      'content.1': {
        kind: 'dsTable',
        title: '明细',
        columns: ['时间', '电量'],
        rows: [
          ['09-01', '12.5'],
          ['09-02', '13.0'],
        ],
      },
      'content.2': {
        kind: 'line',
        title: '趋势',
        categories: ['09-01'],
        series: [{ name: '电量', points: [], values: ['1'] }],
      },
    },
  })
  await flushPromises()
  expectWordLayout(host)
  const position = editor.state.doc.child(0).nodeSize
  editor.view.dispatch(
    editor.state.tr.setNodeMarkup(position, undefined, {
      ...editor.state.doc.child(1).attrs,
      keys: ['e', 'w'],
    }),
  )
  const table = host.querySelector('[data-report-node="dsTable"]')
  expect(
    table?.querySelector('table.report-paper-table--skeleton'),
  ).not.toBeNull()
  expect(table?.textContent).toContain('点击配置')
})

/** 验证前方插入段落导致路径偏移后，无固定标识的节点不会误用旧位置试算值。 */
it('前面插入段落后路径变化，无 node_id 的节点不会错拿别处的值', async () => {
  const { host, editor, store } = mountEditor()
  store.set({
    period: '2026-09',
    signatures: previewSignatures(current(editor)),
    nodes: {
      'content.0.content.1': { kind: 'metricRef', text: '123.45 kWh' },
    },
  })
  await flushPromises()
  editor.commands.insertContentAt(0, {
    type: 'paragraph',
    content: [{ type: 'metricRef', attrs: { expr: '{能耗}', unit: 'kWh' } }],
  })
  store.refresh()
  const values = [...host.querySelectorAll('[data-report-node="metricRef"]')]
  expect(values.map((item) => item.textContent)).toEqual([
    '{能耗}kWh',
    '{能耗}kWh',
  ])
})

/** 验证试算结果与上下文未变时刷新节点视图不执行 JSON.stringify 也不重复重绘。 */
it('业务节点在输入未变化时复用指纹与渲染快照，零序列化跳过重绘', async () => {
  let orientation: 'portrait' | 'landscape' = 'portrait'
  let colName = '电量'
  const store = createPreviewStore()
  const host = document.createElement('div')
  document.body.appendChild(host)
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
      ...createBusinessExtensions(store, {
        page: () => ({ orientation, size: 'A4' }),
        columnsOf: (source) =>
          source === 'energy'
            ? [{ key: 'e', name: colName, dataType: 'number' }]
            : [],
      }),
    ],
    content: DOC,
  })
  editors.push(editor)

  store.set({
    period: '2026-09',
    signatures: previewSignatures(current(editor)),
    nodes: {
      'content.2': {
        kind: 'line',
        title: '趋势',
        categories: ['09-01'],
        series: [{ name: '电量', points: [], values: ['1'] }],
      },
    },
  })
  await flushPromises()
  expect(chart.setOption).toHaveBeenCalledTimes(1)

  const stringifySpy = vi.spyOn(JSON, 'stringify')
  try {
    store.refresh()
    store.refresh()
    expect(stringifySpy).not.toHaveBeenCalled()
    expect(chart.setOption).toHaveBeenCalledTimes(1)

    colName = '总电量'
    store.refresh()
    expect(
      host.querySelector('[data-report-node="dsTable"]')?.textContent,
    ).toContain('总电量')
    orientation = 'landscape'
    store.refresh()
    expect(stringifySpy).not.toHaveBeenCalled()
  } finally {
    stringifySpy.mockRestore()
  }
})
