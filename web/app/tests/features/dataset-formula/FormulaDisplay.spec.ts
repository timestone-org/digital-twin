/** @fileoverview 台账列表与草稿预览的数学结构、原文复制和长公式边界。 */
import '@/testing/katexDom'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, it, expect, vi } from 'vitest'
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import { sourceLatex } from '@/features/dataset-formula/ledgerLatex'
import { copyText } from '@/utils/clipboard'

vi.mock('@/utils/clipboard', () => ({ copyText: vi.fn() }))
enableAutoUnmount(afterEach)
afterEach(() => vi.resetAllMocks())

function render(source: string) {
  return mount(FormulaDisplay, {
    props: { source },
    global: { stubs: { teleport: true } },
  })
}
it.each([
  ['({本期} - PREV({本期}, 1)) / PREV({本期}, 1) * 100', 'mfrac'],
  ["AVG_OVER({值}, '1h')", 'munder'],
  ['SUM_ALL({电耗})', 'munder'],
  ['IF({合计} > 0, {蒸汽} / {合计}, 0)', 'mtr mfrac'],
  ['IFS({a}<=0, 0, {a}>=1, 1, SQRT({a}))', 'mtr msqrt'],
  ['POW({冷量},2)', 'msup'],
  ['{温度} ** 2', 'msup'],
  ['1.2e-6 * {值}', 'msup'],
  ['@折标煤({燃气.流量})', 'mtext'],
  ["PREDICT('power_v2', {温度}, {湿度%})", 'mtext'],
])('%s 保留二维排版', (source, selector) => {
  expect(
    render(source)
      .find('math ' + selector)
      .exists(),
  ).toBe(true)
})

it.each([
  '',
  '  ',
  '1)',
  'IF(a,b,)',
  'IF(,)',
  "SUM('x",
  '{缺失',
  'SQRT(',
  '('.repeat(65) + '1' + ')'.repeat(65),
  'x'.repeat(2001),
])('%s 未闭合或超限的公式保留原文', (source) => {
  expect(sourceLatex(source)).toBeNull()
  expect(render(source).get('code').element.textContent).toBe(source)
})
it('整除、求余和连幂不误排为真除法或左结合幂', () => {
  const wrapper = render('{x} // 3 + {y} % 2 + 2 ** 3 ** 4')
  expect(wrapper.get('.katex-html').text()).toContain('整除')
  expect(wrapper.find('mfrac,msup').exists()).toBe(false)
})
it('列名和引号内的内容不得解释为运算符、宏或 HTML', () => {
  const source = String.raw`IF({A-B}>0, 'x,y/z', '<img src=x onerror=1>\href{javascript:1}{x}')`
  const wrapper = render(source)
  expect(wrapper.get('.katex-html').text()).toContain('【A-B】')
  expect(wrapper.find('img,a,script,mfrac').exists()).toBe(false)
  expect(wrapper.findAll('math mtr')).toHaveLength(2)
})
it('过长的变量可切为编号，同一个变量只出现一次，复制仍为原式', async () => {
  const key = '循环冷却水进水温度_1'
  const source = `{${key}}/({校准值}+{${key}})`
  const wrapper = render(source)
  await wrapper.get('[aria-label="展开查看公式"]').trigger('click')
  const action = wrapper.get('.ledger-detail button')
  await action.trigger('click')
  expect(wrapper.findAll('.ledger-variables li')).toHaveLength(2)
  expect(wrapper.get('.ledger-variables li').text()).toContain(key)
  expect(
    wrapper.findAll('.ledger-detail .ledger-math-scroll math msub'),
  ).toHaveLength(3)
  const copy = wrapper
    .findAll('button')
    .find((button) => button.text().includes('复制原文'))
  vi.mocked(copyText).mockResolvedValueOnce(true)
  await copy?.trigger('click')
  expect(copyText).toHaveBeenCalledWith(source)
  await action.trigger('click')
  expect(wrapper.find('.ledger-variables').exists()).toBe(false)
})
it('2000 字符的公式按原序保留全部 285 个变量', () => {
  const variables = Array.from(
    { length: 285 },
    (_, i) => 'V' + String(i + 1).padStart(3, '0'),
  )
  const source = variables.map((name) => '{' + name + '}').join('+') + ' + 100'
  expect(source).toHaveLength(2000)
  expect(
    render(source)
      .findAll('.katex-html .text')
      .map((t) => t.text()),
  ).toEqual(variables)
})
