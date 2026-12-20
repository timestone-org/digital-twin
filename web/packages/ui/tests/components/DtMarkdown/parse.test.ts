/** @fileoverview DtMarkdown 块级与行内语法解析及安全降级契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  parseMarkdown,
  type MdBlock,
} from '../../../src/components/DtMarkdown/blocks'
import {
  parseInline,
  type MdSpan,
} from '../../../src/components/DtMarkdown/inline'

/**
 * 提取块节点的类型名称列表。
 * @param blocks 解析得到的块节点集合
 */
function kinds(blocks: readonly MdBlock[]): string[] {
  return blocks.map((one) => one.kind)
}

/**
 * 将行内片段序列展平为纯文本。
 * @param spans 解析得到的行内片段集合
 */
function flatten(spans: readonly MdSpan[]): string {
  return spans
    .map((span) =>
      span.kind === 'text' || span.kind === 'code'
        ? span.text
        : flatten(span.spans),
    )
    .join('')
}

/** 验证标题、段落、列表、表格、代码围栏与引用等块级解析契约。 */
describe('块', () => {
  /** 验证多种块级语法各自解析为对应节点类型。 */
  it('标题、段落、列表、代码块各归各', () => {
    const blocks = parseMarkdown(
      [
        '## 做法',
        '先查点位。',
        '',
        '- 第一步',
        '- 第二步',
        '',
        '```json',
        '{}',
        '```',
      ].join('\n'),
    )

    expect(kinds(blocks)).toEqual(['heading', 'paragraph', 'list', 'code'])
  })

  /** 验证段落内部换行字符被保留。 */
  it('段落里的换行留着', () => {
    const [block] = parseMarkdown('第一行\n第二行')

    expect(block?.kind).toBe('paragraph')
    expect(block?.kind === 'paragraph' && flatten(block.spans)).toBe(
      '第一行\n第二行',
    )
  })

  /** 验证未闭合的代码围栏仍解析为代码块。 */
  it('没闭合的代码围栏照样成块', () => {
    const blocks = parseMarkdown('```json\n{"a":')

    expect(kinds(blocks)).toEqual(['code'])
  })

  /** 验证有序列表保留起始序号。 */
  it('有序列表记住起始序号', () => {
    const [block] = parseMarkdown('3. 丙\n4. 丁')

    expect(block?.kind === 'list' && block.ordered).toBe(true)
    expect(block?.kind === 'list' && block.start).toBe(3)
  })

  /** 验证列表项支持嵌套块级内容。 */
  it('列表项里还能有块', () => {
    const [block] = parseMarkdown('- 第一步\n  - 更细的一步')
    const first = block?.kind === 'list' ? block.items[0] : []

    expect(kinds(first ?? [])).toEqual(['paragraph', 'list'])
  })

  /** 验证间隔空行的列表项合并为同一列表。 */
  it('项之间隔一个空行仍是同一个列表', () => {
    const blocks = parseMarkdown('- 甲\n\n- 乙')

    expect(kinds(blocks)).toEqual(['list'])
    expect(blocks[0]?.kind === 'list' && blocks[0].items).toHaveLength(2)
  })

  /** 验证表格语法解析出表头与数据行。 */
  it('表格解出表头与数据行', () => {
    const [block] = parseMarkdown(
      '| 槽位 | 点位 |\n| --- | --- |\n| 温度 | K1_TT |',
    )

    expect(block?.kind).toBe('table')
    expect(block?.kind === 'table' && block.head).toHaveLength(2)
    expect(block?.kind === 'table' && block.rows).toHaveLength(1)
  })

  /** 验证分隔线解析为 rule 节点而非列表。 */
  it('分隔线不会被当成没有序号的列表', () => {
    expect(kinds(parseMarkdown('---'))).toEqual(['rule'])
  })

  /** 验证段落紧邻其他块级语法时正确拆分。 */
  it('段落紧接标题、围栏、分隔线、引用、列表或表格时正确分段', () => {
    expect(kinds(parseMarkdown('前文\n## 标题'))).toEqual([
      'paragraph',
      'heading',
    ])
    expect(kinds(parseMarkdown('前文\n```ts\n1\n```'))).toEqual([
      'paragraph',
      'code',
    ])
    expect(kinds(parseMarkdown('前文\n---'))).toEqual(['paragraph', 'rule'])
    expect(kinds(parseMarkdown('前文\n> 引用'))).toEqual(['paragraph', 'quote'])
    expect(kinds(parseMarkdown('前文\n- 项'))).toEqual(['paragraph', 'list'])
    expect(
      kinds(parseMarkdown('前文\n| A | B |\n| - | - |\n| 1 | 2 |')),
    ).toEqual(['paragraph', 'table'])
  })

  /** 验证超深嵌套的引用与列表安全降级为段落。 */
  it('超过最大嵌套深度的引用与列表安全降级为段落', () => {
    const deepQuote = `${'> '.repeat(40)}深层引用`
    const deepList = Array.from(
      { length: 40 },
      (_, i) => `${'  '.repeat(i)}- 项${i}`,
    ).join('\n')
    expect(parseMarkdown(deepQuote)).toHaveLength(1)
    expect(parseMarkdown(deepList)).toHaveLength(1)
  })
})

/** 验证强调、行内代码、链接白名单与边界输入的行内解析契约。 */
describe('行内', () => {
  /** 验证词内下划线保留为纯文本字面量。 */
  it.each([
    ['两个点位名', 'K1_TT 与 K2_TT 的温差'],
    ['字段名之间', 'a_b c_d'],
    ['蛇形字段名', 'node_key_value'],
    ['单词内成对', 'foo_bar_baz'],
    ['单词内双下划线', 'foo__bar__baz'],
    ['紧贴中文', '温度_平均_值'],
  ])('词内下划线按字面保留：%s', (_name, text) => {
    expect(parseInline(text)).toEqual([{ kind: 'text', text }])
  })

  /** 验证词外下划线正常解析为强调语义。 */
  it.each([
    ['空格包围', '看 _强调_ 这里', 'em'],
    ['行首行尾', '_强调_', 'em'],
    ['紧贴标点', '（_强调_）', 'em'],
    ['双下划线', '看 __要紧__ 这里', 'strong'],
  ])('词外的下划线仍是强调：%s', (_name, text, kind) => {
    expect(parseInline(text).some((span) => span.kind === kind)).toBe(true)
  })

  /** 验证粗体、行内代码与链接分别解析为对应节点。 */
  it('粗体、行内代码、链接各归各', () => {
    const spans = parseInline('**要紧**：写 `items` 见 [文档](https://a.b)')

    expect(spans.map((one) => one.kind)).toEqual([
      'strong',
      'text',
      'code',
      'text',
      'link',
    ])
  })

  /** 验证行内代码内的星号按字面量保留。 */
  it('反引号里的星号是字面量', () => {
    const spans = parseInline('`**不是粗体**`')

    expect(spans).toEqual([{ kind: 'code', text: '**不是粗体**' }])
  })

  /** 验证双星号粗体优先级高于单星号斜体。 */
  it('两个星号赢过一个', () => {
    const [span] = parseInline('**粗**')

    expect(span?.kind).toBe('strong')
  })

  /** 验证非白名单协议链接降级为纯文本。 */
  it('协议不在白名单里的链接降级成纯文字', () => {
    const spans = parseInline('[点我](javascript:alert(1))')

    expect(spans.every((one) => one.kind === 'text')).toBe(true)
  })

  /** 验证尖括号原样保留为文本字符。 */
  it('尖括号原样留在文字里，不当标记', () => {
    const spans = parseInline('<script>alert(1)</script>')

    expect(flatten(spans)).toBe('<script>alert(1)</script>')
  })

  /** 验证边界输入与未闭合标记解析保持线性耗时且不丢内容。 */
  it('空串、深度嵌套行内标记、下划线边界与未闭合链接均保持线性且无丢失', () => {
    expect(parseInline('')).toEqual([])

    const deepInline = `${'~~**'.repeat(12)}核${'**~~'.repeat(12)}`
    expect(flatten(parseInline(deepInline))).toContain('核')

    const mixedSingle = parseInline('_a_b _ok_ 与 _跨行\n_后行_')
    expect(mixedSingle.filter((s) => s.kind === 'em')).toHaveLength(2)

    expect(
      parseInline('__甲__乙 __丙__').some((s) => s.kind === 'strong'),
    ).toBe(true)
    expect(parseInline('__甲__乙')).toEqual([
      { kind: 'text', text: '__甲__乙' },
    ])
    expect(parseInline('前__甲__')).toEqual([
      { kind: 'text', text: '前__甲__' },
    ])

    const linkCases = parseInline(
      '[跨行\n](https://a) [无括号] [空格](https://a b) [未闭合](https://a [合法](https://ok.example)',
    )
    expect(linkCases.some((s) => s.kind === 'link')).toBe(true)

    const start = performance.now()
    expect(parseInline('[a'.repeat(5000))).toHaveLength(1)
    expect(performance.now() - start).toBeLessThan(50)
  })
})
