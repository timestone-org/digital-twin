/** @fileoverview DtMarkdown 的结构渲染、XSS 防护与线性解析复杂度契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtMarkdown from '../../../src/components/DtMarkdown/DtMarkdown.vue'
import {
  parseMarkdown,
  type MdBlock,
} from '../../../src/components/DtMarkdown/blocks'

/**
 * 挂载并渲染指定的 Markdown 文本。
 * @param text 待渲染的 Markdown 原文
 */
function render(text: string) {
  return mount(DtMarkdown, { props: { text } })
}

/** 验证常见 Markdown 块级与行内语法均渲染为对应 DOM 结构。 */
describe('正文渲染', () => {
  /** 验证无序列表渲染为 li 列表项。 */
  it('列表渲染成真的列表', () => {
    const wrapper = render('- 甲\n- 乙')

    expect(wrapper.findAll('li')).toHaveLength(2)
  })

  /** 验证有序列表保留起始序号属性。 */
  it('有序列表沿用它自己的起始序号', () => {
    const wrapper = render('3. 丙\n4. 丁')

    expect(wrapper.find('ol').attributes('start')).toBe('3')
  })

  /** 验证代码块独立渲染为 pre code 节点。 */
  it('代码块单独一块，不掺进段落', () => {
    const wrapper = render('看这个：\n\n```json\n{"a":1}\n```')

    expect(wrapper.find('pre code').text()).toBe('{"a":1}')
  })

  /** 验证表格渲染出表头与单元格节点。 */
  it('表格渲染成表格', () => {
    const wrapper = render('| 槽位 | 点位 |\n| --- | --- |\n| 温度 | K1 |')

    expect(wrapper.findAll('th')).toHaveLength(2)
    expect(wrapper.findAll('td')).toHaveLength(2)
  })

  /** 验证粗体与行内代码各自渲染为语义标签。 */
  it('粗体与行内代码各自成元素', () => {
    const wrapper = render('**要紧**：写 `items`')

    expect(wrapper.find('strong').text()).toBe('要紧')
    expect(wrapper.find('code').text()).toBe('items')
  })

  /** 验证斜体与删除线各自渲染为语义标签。 */
  it('斜体与删除线各自成元素', () => {
    const wrapper = render('*斜的* 与 ~~划掉的~~')

    expect(wrapper.find('em').text()).toBe('斜的')
    expect(wrapper.find('del').text()).toBe('划掉的')
  })

  /** 验证引用块渲染为 blockquote 元素。 */
  it('引用块单独成块', () => {
    const wrapper = render('> 保存之后才会有实时数值')

    expect(wrapper.find('blockquote').text()).toContain('保存之后')
  })

  /** 验证二级标题降级渲染为四级标题。 */
  it('标题降级渲染，不抢页面标题的层级', () => {
    const wrapper = render('## 做法')

    expect(wrapper.find('h4').text()).toBe('做法')
  })

  /** 验证块列表重排时复用既有 DOM 节点。 */
  it('传入的块被重排时复用原来的 DOM', async () => {
    const first: MdBlock = {
      kind: 'paragraph',
      spans: [{ kind: 'text', text: '甲' }],
    }
    const second: MdBlock = {
      kind: 'paragraph',
      spans: [{ kind: 'text', text: '乙' }],
    }
    const wrapper = mount(DtMarkdown, { props: { blocks: [first, second] } })
    const original = wrapper.findAll('p')[1]?.element

    await wrapper.setProps({ blocks: [second, first] })

    expect(wrapper.get('p').element).toBe(original)
  })

  /** 验证流式追加时保留重复列表项与表格单元格 DOM。 */
  it('流式追加时保留重复列表项和表格单元格的 DOM', async () => {
    const source = '- 甲\n- 甲\n\n| A | A |\n| --- | --- |\n| 甲 | 乙'
    const wrapper = render(source)
    const items = wrapper.findAll('li').map((item) => item.element)
    const cells = wrapper.findAll('td').map((cell) => cell.element)

    await wrapper.setProps({ text: source + '丙 |\n| 甲 | 乙丙 |' })

    expect(wrapper.findAll('li').map((item) => item.element)).toEqual(items)
    expect(
      wrapper
        .findAll('td')
        .slice(0, 2)
        .map((cell) => cell.element),
    ).toEqual(cells)
    expect(wrapper.findAll('td').map((cell) => cell.text())).toEqual([
      '甲',
      '乙丙',
      '甲',
      '乙丙',
    ])
  })
})

/** 验证组件不渲染可执行 HTML 或危险协议链接。 */
describe('不许渲染出可执行的东西', () => {
  /** 验证内联 script 标签按纯文本展示而不执行。 */
  it('正文里复读回来的 HTML 原样显示成文字', () => {
    const wrapper = render('注意 <script>alert(1)</script> 这一段')

    expect(wrapper.find('script').exists()).toBe(false)
    expect(wrapper.text()).toContain('<script>alert(1)</script>')
  })

  /** 验证内联 img 标签不会被渲染成图片元素。 */
  it('img 标签也一样，不会去发请求', () => {
    const wrapper = render('<img src=x onerror="alert(1)">')

    expect(wrapper.find('img').exists()).toBe(false)
  })

  /** 验证非白名单协议链接不生成可点击的 a 标签。 */
  it('协议不在白名单里的链接不生成可点的 a', () => {
    const wrapper = render('[点我](javascript:alert(1))')

    expect(wrapper.find('a').exists()).toBe(false)
    expect(wrapper.text()).toContain('点我')
  })

  /** 验证安全外链自动附加 noopener 属性。 */
  it('正常外链带上 noopener', () => {
    const wrapper = render('[文档](https://example.com)')

    expect(wrapper.find('a').attributes('rel')).toContain('noopener')
  })
})

/** 验证病态或深层嵌套输入下的线性解析耗时契约。 */
describe('解析复杂度与 ReDoS 防护', () => {
  /** 验证深层嵌套引用与列表保持线性解析耗时。 */
  it('深层嵌套引用与列表保持线性解析耗时', () => {
    const nestedQuotes = [
      'a',
      ...Array.from({ length: 18 }, (_, i) => `${'> '.repeat(i + 1)}a`),
    ].join('\n')
    const nestedLists = [
      'a',
      ...Array.from({ length: 18 }, (_, i) => `${'  '.repeat(i)}- a`),
    ].join('\n')

    const startQuotes = performance.now()
    const quoteBlocks = parseMarkdown(nestedQuotes)
    const quotesMs = performance.now() - startQuotes

    const startLists = performance.now()
    const listBlocks = parseMarkdown(nestedLists)
    const listsMs = performance.now() - startLists

    expect(quoteBlocks.length).toBeGreaterThan(0)
    expect(listBlocks.length).toBeGreaterThan(0)
    expect(quotesMs).toBeLessThan(50)
    expect(listsMs).toBeLessThan(50)
  })

  /** 验证长表格分隔线异常输入不触发回溯超时。 */
  it('病态表格分隔线不触发多项式 ReDoS', () => {
    const n = 120
    const badTable = `a | b\n${' '.repeat(n)}${'-'.repeat(n)}${' '.repeat(n)}x`

    const start = performance.now()
    const blocks = parseMarkdown(badTable)
    const elapsedMs = performance.now() - start

    expect(blocks[0]?.kind).toBe('paragraph')
    expect(elapsedMs).toBeLessThan(50)
  })

  /** 验证大量未闭合下划线输入保持线性耗时且正常语法有效。 */
  it('行内未闭合下划线与混合标记保持线性耗时且不破坏正常下划线语法', () => {
    const adversarial = `${'`x` '.repeat(400)}${' __a'.repeat(400)}`
    const start = performance.now()
    const blocks = parseMarkdown(adversarial)
    const elapsedMs = performance.now() - start

    expect(blocks.length).toBe(1)
    expect(elapsedMs).toBeLessThan(50)

    const wrapper = render('__粗体__ 与 _斜体_ 以及 point_name_1')
    expect(wrapper.find('strong').text()).toBe('粗体')
    expect(wrapper.find('em').text()).toBe('斜体')
    expect(wrapper.text()).toContain('point_name_1')
  })

  /** 验证具名插槽 #code 可接管特定语言围栏代码块的渲染。 */
  it('具名插槽 #code 可接管特定语言围栏代码块的渲染', () => {
    const wrapper = mount(DtMarkdown, {
      props: { text: '```mermaid\nflowchart TD\nA-->B\n```' },
      slots: {
        code: (slotProps: { lang: string; text: string }) =>
          `[${slotProps.lang}]${slotProps.text}`,
      },
    })
    expect(wrapper.find('pre').exists()).toBe(false)
    expect(wrapper.text()).toBe('[mermaid]flowchart TD\nA-->B')
  })
})
