/**
 * @fileoverview 公式记号树渲染组件的功能契约测试，覆盖各类数学与语义节点渲染、未知或残缺节点降级以及超深嵌套保护。
 */
import '@/testing/katexDom'
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'

import FormulaNotation from '@/pages/Dataset/TableDetail/components/FormulaNotation.vue'

enableAutoUnmount(afterEach)

/**
 * 渲染记号树节点并提取主要展示文本。
 * @param node 待渲染的记号树节点
 */
function render(node: unknown): string {
  const wrapper = mount(FormulaNotation, { props: { node } })
  return wrapper.find('math semantics > :first-child').exists()
    ? wrapper.get('math semantics > :first-child').text()
    : wrapper.text()
}

const COL = { t: 'col', name: '进水量', unit: 'm³', key: 'inflow' } // 测试用列引用节点

/** 校验各类标准记号树节点的渲染输出。 */
describe('后端产得出的每一种节点', () => {
  /** 验证列引用显示列名并将写法和单位置于悬停提示。 */
  it('列引用显示列名，写法与单位收进悬停', () => {
    const wrapper = mount(FormulaNotation, { props: { node: COL } })
    expect(wrapper.get('.katex-html').text()).toBe('进水量')
    expect(wrapper.get('.katex-html .text').attributes('title')).toBe(
      '{inflow}（m³）',
    )
  })

  /** 验证跨表引用渲染为表名与列名组合。 */
  it('跨表引用画成「表名·列名」，让人一眼看出不是本表的数', () => {
    const wrapper = mount(FormulaNotation, {
      props: {
        node: {
          t: 'ext',
          table: '产量台账',
          table_code: 'output',
          name: '产量',
          unit: null,
          key: 'qty',
        },
      },
    })
    expect(wrapper.get('.katex-html').text()).toBe('产量台账⋅产量')
    expect(wrapper.get('.katex-html .text').attributes('title')).toBe(
      '{output.qty}',
    )
  })

  /**
   * 验证基础数值、运算符、聚合等节点能输出预期文本。
   * @param node 待渲染的记号树节点
   * @param text 期望输出的归一化文本
   */
  it.each([
    [{ t: 'num', v: '3600' }, '3600'],
    [{ t: 'text', v: '空', raw: null }, '「空」'],
    [{ t: 'paren', x: { t: 'num', v: '1' } }, '(1)'],
    [{ t: 'frac', num: { t: 'num', v: '1' }, den: { t: 'num', v: '2' } }, '12'],
    [
      { t: 'bin', op: '×', l: { t: 'num', v: '2' }, r: { t: 'num', v: '3' } },
      '2×3',
    ],
    [{ t: 'cmp', op: '≥', l: COL, r: { t: 'num', v: '0' } }, '进水量≥0'],
    [{ t: 'neg', x: { t: 'num', v: '1' } }, '−1'],
    [{ t: 'not', x: { t: 'num', v: '1' } }, '非1'],
    [{ t: 'pow', base: { t: 'num', v: '2' }, exp: { t: 'num', v: '3' } }, '23'],
    [{ t: 'sqrt', x: { t: 'num', v: '9' } }, '9'],
    [{ t: 'prev', x: COL, n: 1 }, '上一条的进水量'],
    [{ t: 'prev', x: COL, n: 3 }, '上第 3 条的进水量'],
    [
      { t: 'agg', sym: 'Σ', label: '近 3 个月', func: 'SUM_OVER', x: COL },
      '∑近 3 个月(进水量)',
    ],
  ])('画得出 %o', (node, text) => {
    expect(render(node).replace(/[\s\u2061\u200b]+/g, '')).toBe(
      text.replace(/[\s\u2061\u200b]+/g, ''),
    )
  })

  /** 验证逻辑节点在操作数之间插入逻辑连接词。 */
  it('逻辑节点在每一项之间插一个「且 / 或」', () => {
    const text = render({
      t: 'logic',
      op: '且',
      args: [
        { t: 'num', v: '1' },
        { t: 'num', v: '2' },
        { t: 'num', v: '3' },
      ],
    })
    expect(text.replace(/[\s\u2061\u200b]+/g, '')).toBe('1且2且3')
  })

  /** 验证函数节点按函数名与参数列表格式渲染。 */
  it('函数画成 名字(参数, 参数)', () => {
    const text = render({
      t: 'fn',
      name: 'ROUND',
      label: '四舍五入',
      args: [COL, { t: 'num', v: '2' }],
    })
    expect(text.replace(/[\s\u2061\u200b]+/g, '')).toBe('ROUND(进水量,2)')
  })

  /** 验证分段节点展开为多行分支并在末行显示「否则」。 */
  it('分段摊成大括号，每一档一行，末行是「否则」', () => {
    const text = render({
      t: 'cases',
      arms: [
        {
          t: 'arm',
          cond: { t: 'cmp', op: '>', l: COL, r: { t: 'num', v: '0' } },
          then: { t: 'num', v: '1' },
        },
      ],
      else: { t: 'num', v: '0' },
    }).replace(/[\s\u2061\u200b]+/g, '')
    expect(text).toContain('1若进水量>0')
    expect(text).toContain('0否则')
  })
})

/** 校验异常与超深记号树节点的降级渲染。 */
describe('降级', () => {
  /**
   * 验证未知或残缺节点降级为占位符且不抛错。
   * @param _name 异常场景描述
   * @param node 待渲染的异常节点
   */
  it.each([
    ['未来才有的新记号', { t: 'matrix', rows: [] }],
    ['少了子字段的分式', { t: 'frac', num: { t: 'num', v: '1' } }],
    ['子节点是个裸数字', { t: 'paren', x: 7 }],
    ['args 不是数组', { t: 'fn', name: 'ABS', args: 'oops' }],
    ['整棵树是 null', null],
    ['整棵树是字符串', '看不懂'],
    ['没有 t', { name: 'ABS' }],
  ])('%s 画成占位而不是抛错', (_name, node) => {
    expect(() => render(node)).not.toThrow()
    expect(render(node)).toContain('?')
  })

  /** 验证 200 层嵌套括号节点能正常渲染且不溢出栈。 */
  it('⚠ 深到 200 层也只是画出来，不许把栈打穿', () => {
    let node: unknown = { t: 'num', v: '1' }
    for (let at = 0; at < 200; at += 1) node = { t: 'paren', x: node }
    expect(() => render(node)).not.toThrow()
  })
})

/** 验证连续相加的左深树完整保留全部变量标签。 */
it('后端连续相加的左深树不能丢掉前 29 个变量', () => {
  const labels = Array.from(
    { length: 285 },
    (_, i) => 'V' + String(i + 1).padStart(3, '0'),
  )
  const node = labels
    .map((key) => ({ t: 'col', name: key, key }))
    .reduce<unknown>((l, r) => (l ? { t: 'bin', op: '+', l, r } : r), null)
  const wrapper = mount(FormulaNotation, { props: { node } })
  expect(wrapper.findAll('.katex-html .text').map((t) => t.text())).toEqual(
    labels,
  )
})

/** 验证多层根式、分式与幂组合结构能正确渲染。 */
it('多层根式和数值幂的结构来自校验回执', () => {
  const node = {
    t: 'sqrt',
    x: {
      t: 'frac',
      num: { t: 'pow', base: COL, exp: { t: 'num', v: '2' } },
      den: { t: 'num', v: '3' },
    },
  }
  const wrapper = mount(FormulaNotation, { props: { node } })
  expect(wrapper.find('math msqrt mfrac msup').exists()).toBe(true)
})

/** 验证嵌套深度超过展示预算时回退展示原始公式文本。 */
it('嵌套超过展示预算时退回原文，不显示截断的公式', () => {
  let node: unknown = COL
  for (let depth = 0; depth < 257; depth++) node = { t: 'paren', x: node }
  const wrapper = mount(FormulaNotation, {
    props: { node, source: '{inflow}' },
  })
  expect(wrapper.get('code').text()).toBe('{inflow}')
})
