/**
 * @fileoverview 公式文本纯逻辑的测试套件，验证插入落点、引用格式、函数与运算符片段、条件分支拆解拼回及引用提取规则。
 */
import { describe, expect, it } from 'vitest'

import {
  columnRef,
  composeBranches,
  externalRef,
  functionSnippet,
  librarySnippet,
  operatorSnippet,
  operatorTokens,
  referencedKeys,
  spliceText,
  splitBranches,
  windowHint,
  windowSnippet,
} from '@/pages/Dataset/TableDetail/scripts/formulaText'

/** 验证文本片段插入与选区替换后的光标位置计算。 */
describe('插入落点', () => {
  /** 验证替换选区后光标停留在指定的片段偏移处。 */
  it('把选区那一段换掉，光标落在片段内的指定偏移', () => {
    const result = spliceText('abcdef', 2, 4, 'XY', 1)
    expect(result.text).toBe('abXYef')
    expect(result).toMatchObject({ start: 3, end: 3 })
  })

  /** 验证选区起止相同时执行纯插入。 */
  it('起止相同即纯插入', () => {
    expect(spliceText('ab', 1, 1, 'Z').text).toBe('aZb')
  })

  /** 验证未指定光标偏移时默认落在插入片段末尾。 */
  it('缺省光标落在片段末尾', () => {
    const result = spliceText('', 0, 0, '{进水量}')
    expect(result.start).toBe('{进水量}'.length)
  })
})

/** 验证本表列与跨表列的引用语法生成规则。 */
describe('引用写法', () => {
  /** 验证本表列引用采用单列标识占位符格式。 */
  it('本表列写 {列key}', () => {
    expect(columnRef('进水量')).toBe('{进水量}')
  })

  /** 验证跨表列引用包含表编码与列标识。 */
  it('跨表列写 {表code.列key}', () => {
    expect(externalRef('water', 'inflow')).toBe('{water.inflow}')
  })
})

/** 验证函数调用片段生成与光标落点规则。 */
describe('函数片段', () => {
  /** 验证零参函数生成带括号调用并将光标置于末尾。 */
  it('零参函数必须带括号，光标停在整段之后', () => {
    const payload = functionSnippet({
      name: 'PI',
      min_args: 0,
      signature: 'PI()',
    })
    expect(payload).toEqual({ snippet: 'PI()', caret: 4 })
  })

  /** 验证无选区时有参函数将光标定位至括号内。 */
  it('没选中内容时光标送进括号', () => {
    const payload = functionSnippet({
      name: 'ABS',
      min_args: 1,
      signature: 'ABS(x)',
    })
    expect(payload).toEqual({ snippet: 'ABS()', caret: 4 })
  })

  /** 验证存在选区时将选中文本包裹进函数参数中。 */
  it('有选中内容就套住它', () => {
    const payload = functionSnippet(
      { name: 'ABS', min_args: 1, signature: 'ABS(x)' },
      '{a} - {b}',
    )
    expect(payload.snippet).toBe('ABS({a} - {b})')
  })

  /** 验证时间窗函数预填签名中的时间窗参数。 */
  it('⚠ 时间窗那一档的窗口取自目录签名，不是前端写死的默认值', () => {
    const payload = functionSnippet({
      name: 'ALL_ZERO_OVER',
      min_args: 2,
      signature: "ALL_ZERO_OVER({列}, '12mo')",
    })
    expect(payload.snippet).toBe("ALL_ZERO_OVER(, '12mo')")
  })

  /** 验证仅当签名包含时间窗字面量时提取窗口提示。 */
  it('签名里没有窗口就不补第二个参数', () => {
    expect(windowHint('ABS(x)')).toBeNull()
    expect(windowHint("SUM_OVER({列}, '1h')")).toBe('1h')
  })
})

/** 验证库公式、运算符拆分及时间窗片段格式。 */
describe('库公式与运算符片段', () => {
  /** 验证库公式调用带括号并将光标置于括号内。 */
  it('库公式零参也带括号，光标进括号', () => {
    expect(librarySnippet('tce')).toEqual({ snippet: '@tce()', caret: 5 })
  })

  /** 验证合并的运算符字符串按空白拆分为独立令牌。 */
  it('⚠ 目录把同一类的几个运算符写在一格里，要拆开才能逐个插', () => {
    expect(operatorTokens('>  >=  <  <=')).toEqual(['>', '>=', '<', '<='])
    expect(operatorTokens('( )')).toEqual(['(', ')'])
    expect(operatorTokens('and  or')).toEqual(['and', 'or'])
    expect(operatorTokens('   ')).toEqual([])
  })

  /** 验证括号不补空格而其余运算符两侧补空格。 */
  it('括号贴着写，其余两侧补空格', () => {
    expect(operatorSnippet('(').snippet).toBe('(')
    expect(operatorSnippet('+').snippet).toBe(' + ')
  })

  /** 验证时间窗字面量外层包裹单引号。 */
  it('时间窗字面量带引号：不带引号解析不过', () => {
    expect(windowSnippet('3mo').snippet).toBe("'3mo'")
  })
})

/** 验证条件分支公式的拆解与无损拼回规则。 */
describe('分段拆开与拼回', () => {
  /** 验证 IF 表达式拆解为单条件分支与兜底值。 */
  it('IF 拆成一档加兜底', () => {
    const draft = splitBranches('IF({a} > 0, 1, 0)')
    expect(draft).toEqual({
      arms: [{ cond: '{a} > 0', value: '1' }],
      otherwise: '0',
      form: 'IF',
    })
  })

  /** 验证 IFS 表达式拆解为多个条件分支与兜底值。 */
  it('IFS 拆成多档', () => {
    const draft = splitBranches('IFS({a} > 8, 2, {a} > 6, 1, 0)')
    expect(draft?.arms).toHaveLength(2)
    expect(draft?.otherwise).toBe('0')
  })

  /** 验证嵌套括号和引号内部的逗号不作为顶层参数分隔符。 */
  it('括号与引号里的逗号不是分隔符', () => {
    const draft = splitBranches("IF(ALL_ZERO_OVER({产量}, '12mo'), 0, 1)")
    expect(draft?.arms[0]?.cond).toBe("ALL_ZERO_OVER({产量}, '12mo')")
    expect(draft?.otherwise).toBe('1')
  })

  /** 验证非法或不支持拆解的公式返回 null。 */
  it.each([
    ['{a} + {b}', '不是分支公式'],
    ['IF({a}, 1)', '参数个数不对'],
    ['IFS({a}, 1, {b}, 2)', 'IFS 的参数个数必须是奇数'],
    ['IF({a} > 0, 1, 0) + 3', '整条不是一个 IF 调用'],
    ['IF({a} > 0, 1, 0', '括号没配对'],
    ["IF({a} == 'x, 1, 0)", '引号没闭合'],
  ])('拆不开就退回 null：%s（%s）', (formula) => {
    expect(splitBranches(formula)).toBeNull()
  })

  /** 验证多分支草稿统一拼装为 IFS 形式。 */
  it('多档一律拼成 IFS', () => {
    const text = composeBranches({
      arms: [
        { cond: '{a} > 8', value: '2' },
        { cond: '{a} > 6', value: '1' },
      ],
      otherwise: '0',
      form: 'IF',
    })
    expect(text).toBe('IFS({a} > 8, 2, {a} > 6, 1, 0)')
  })

  /** 验证合法分支公式经过拆解再拼回后与原文一致。 */
  it.each([
    'IF({a} > 0, 1, 0)',
    'IFS({a} > 8, 2, {a} > 6, 1, 0)',
    "IF(ALL_ZERO_OVER({产量}, '12mo'), 0, {能耗} / {产量})",
  ])('⚠ 拆开再拼回逐字还原：%s', (formula) => {
    const draft = splitBranches(formula)
    expect(draft).not.toBeNull()
    expect(draft === null ? '' : composeBranches(draft)).toBe(formula)
  })

  /** 验证单分支 IFS 拼回时保留 IFS 函数名。 */
  it('⚠ 只有一档的 IFS 拼回时仍写 IFS，不许换成 IF', () => {
    const formula = 'IFS({a} > 0, 1, 0)'
    const draft = splitBranches(formula)
    expect(draft?.form).toBe('IFS')
    expect(draft === null ? '' : composeBranches(draft)).toBe(formula)
  })
})

/** 验证从公式文本中提取引用标识的规则。 */
describe('已引用的 key', () => {
  /** 验证同时提取本表引用与完整跨表引用。 */
  it('抓 {...}，跨表引用取整段', () => {
    expect([...referencedKeys('{a} + {water.b} * 2')]).toEqual(['a', 'water.b'])
  })

  /** 验证忽略空白占位符引用。 */
  it('空引用不算', () => {
    expect(referencedKeys('{  } + 1').size).toBe(0)
  })
})
