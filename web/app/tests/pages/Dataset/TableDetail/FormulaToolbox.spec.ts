/**
 * @fileoverview 公式工具箱组件的测试套件，验证列、函数、运算符、时间窗、公式库与跨表引用均由目录配置驱动。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetFormulaCatalog } from '@dt/contracts'
import { DtSelect } from '@dt/ui'

import * as dataset from '@/api/dataset'
import FormulaToolbox from '@/pages/Dataset/TableDetail/components/FormulaToolbox.vue'

// 模拟公式目录测试夹具
const CATALOG: DatasetFormulaCatalog = {
  categories: [
    { value: 'zork', label: '编造分类' },
    { value: 'empty', label: '空分类' },
  ],
  functions: [
    {
      name: 'ZORKIFY',
      category: 'zork',
      signature: 'ZORKIFY(x)',
      description: '把 x 扭一下；带括号的这半句不该出现在小字里',
      example: 'ZORKIFY({a})',
      args: ['x'],
      min_args: 1,
      max_args: 1,
    },
    {
      name: 'ZORK_OVER',
      category: 'zork',
      signature: "ZORK_OVER({列}, '7d')",
      description: '一段时间内扭了几次',
      example: "ZORK_OVER({a}, '7d')",
      args: ['列', '时间范围'],
      min_args: 2,
      max_args: 2,
    },
  ],
  operators: [
    { value: '+', label: '加' },
    { value: '>  >=  <  <=', label: '比较' },
  ],
  window_units: [{ value: '7d', label: '7 天' }],
  rules: ['编造的一条规则'],
  columns: [
    {
      key: 'a',
      name: '甲列',
      unit: 'm³',
      data_type: 'number',
      source: 'point',
    },
    {
      key: 'b',
      name: '乙列',
      unit: null,
      data_type: 'number',
      source: 'manual',
    },
  ],
  tables: [],
  library: [],
}

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 挂载公式工具箱组件。
 * @param over 需要覆盖的目录字段
 * @param selection 当前选中的文本
 */
function open(over: Partial<DatasetFormulaCatalog> = {}, selection = '') {
  return mount(FormulaToolbox, {
    props: {
      catalog: { ...CATALOG, ...over },
      used: new Set(['a']),
      selection,
    },
  })
}

/** 公式工具箱挂载包装器类型。 */
type Toolbox = ReturnType<typeof open>

/** 插入事件载荷结构。 */
interface Payload {
  snippet: string
  caret: number
}

/**
 * 判断事件载荷是否符合插入结构。
 * @param value 待校验的事件载荷
 */
function isPayload(value: unknown): value is Payload {
  if (typeof value !== 'object' || value === null) return false
  return 'snippet' in value && 'caret' in value
}

/**
 * 读取组件发出的所有插入载荷。
 * @param wrapper 组件挂载包装器
 */
function payloads(wrapper: Toolbox): Payload[] {
  const events = wrapper.emitted('insert') ?? []
  return events.flatMap((one) => (isPayload(one[0]) ? [one[0]] : []))
}

/**
 * 点击指定 title 属性的按钮。
 * @param wrapper 组件挂载包装器
 * @param title 目标按钮的 title 属性值
 */
async function clickTitled(wrapper: Toolbox, title: string): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find((one) => one.attributes('title') === title)
  if (button === undefined) throw new Error(`没有 title 为「${title}」的按钮`)
  await button.trigger('click')
}

/** 验证本表列区域的渲染与交互行为。 */
describe('本表的列', () => {
  /** 验证列名称与单位均来源于目录配置。 */
  it('列与单位都来自目录', () => {
    const text = open().text()
    expect(text).toContain('甲列')
    expect(text).toContain('m³')
    expect(text).toContain('乙列')
  })

  /** 验证已引用列会显示额外标记。 */
  it('已引用过的列另加一道标记，不只是变个颜色', () => {
    expect(open().findAll('.ftb-chip--used')).toHaveLength(1)
  })

  /** 验证点击列项会插入对应的列占位符。 */
  it('点一下插 {列key}', async () => {
    const wrapper = open()
    await clickTitled(wrapper, '插入 {a}，单位 m³')
    expect(payloads(wrapper)[0]).toEqual({ snippet: '{a}', caret: 3 })
  })

  /** 验证无可用列时显示空状态提示。 */
  it('一列都没有时说一句，而不是留一片空白', () => {
    expect(open({ columns: [] }).text()).toContain('当前台账暂无其他可引用的列')
  })
})

/** 验证函数列表的展示、分类与搜索行为。 */
describe('函数', () => {
  /** 验证函数列表完全按目录数量与名称渲染。 */
  it('⚠ 目录里有几个就出几个，名字一个都不写死', async () => {
    const wrapper = open()
    await wrapper.get('summary').trigger('click')
    expect(wrapper.text()).toContain('ZORKIFY')
    expect(wrapper.text()).toContain('ZORK_OVER')
    expect(wrapper.text()).toContain('函数（2 个')
  })

  /** 验证分类顺序遵循目录且隐藏空分类筛选钮。 */
  it('分类顺序照目录给的来；一个函数都没有的分类不给筛选钮', () => {
    const wrapper = open()
    expect(wrapper.text()).toContain('编造分类')
    expect(wrapper.text()).not.toContain('空分类')
  })

  /** 验证未知分类的函数会被归入其它分组。 */
  it('⚠ 分类不在目录里的函数收进「其它」，不许整族消失', () => {
    const wrapper = open({ categories: [] })
    expect(wrapper.text()).toContain('其它')
    expect(wrapper.text()).toContain('ZORKIFY')
    expect(wrapper.text()).toContain('ZORK_OVER')
  })

  /** 验证函数悬停说明包含参数数量与示例。 */
  it('元数写进悬停说明，且是后端注入的那一份', () => {
    const wrapper = open()
    const chip = wrapper
      .findAll('button')
      .find((one) => one.text().startsWith('ZORKIFY'))
    expect(chip?.attributes('title')).toContain('（1 个参数）')
    expect(chip?.attributes('title')).toContain('例：ZORKIFY({a})')
  })

  /** 验证带时间窗函数的预填窗口取自签名配置。 */
  it('⚠ 时间窗那一档预填的窗口取自签名，不是前端挑的默认值', async () => {
    const wrapper = open()
    const chip = wrapper
      .findAll('button')
      .find((one) => one.text().startsWith('ZORK_OVER'))
    await chip?.trigger('click')
    expect(payloads(wrapper)[0]?.snippet).toBe("ZORK_OVER(, '7d')")
  })

  /** 验证存在选中文本时提示将包裹选中内容。 */
  it('有选中内容时说清会套住它', () => {
    expect(open({}, '{a} + {b}').text()).toContain('将套住选中的内容')
  })

  /** 验证搜索命中后按回车插入首个匹配函数。 */
  it('搜到了直接回车插第一个匹配项，不用再挪去点', async () => {
    const wrapper = open()
    const box = wrapper.get('input')
    await box.setValue('扭了几次')
    await box.trigger('keydown.enter')
    expect(payloads(wrapper)[0]?.snippet).toBe("ZORK_OVER(, '7d')")
  })

  /** 验证搜索无结果时按回车不发出插入事件。 */
  it('一个都没搜到时回车不插东西，也不报错', async () => {
    const wrapper = open()
    const box = wrapper.get('input')
    await box.setValue('根本没有的函数')
    await box.trigger('keydown.enter')
    expect(payloads(wrapper)).toEqual([])
  })

  /** 验证切换分类筛选后仅保留对应分类的函数。 */
  it('按分类筛只留那一类', async () => {
    const wrapper = open({
      categories: [
        { value: 'zork', label: '编造分类' },
        { value: 'other', label: '另一类' },
      ],
      functions: [
        ...CATALOG.functions,
        {
          name: 'BLORP',
          category: 'other',
          signature: 'BLORP(x)',
          description: '另一类里的',
          example: 'BLORP({a})',
          args: ['x'],
          min_args: 1,
          max_args: 1,
        },
      ],
    })
    const chip = wrapper
      .findAll('.ftb-cat')
      .find((one) => one.text() === '另一类')
    await chip?.trigger('click')
    expect(wrapper.text()).toContain('BLORP')
    expect(wrapper.text()).not.toContain('ZORKIFY')
  })

  /** 验证无匹配函数时提示当前搜索词。 */
  it('搜不到时说清搜的是什么词', async () => {
    const wrapper = open()
    await wrapper.get('input').setValue('对数')
    await flushPromises()
    expect(wrapper.text()).toContain('没有匹配「对数」的函数')
  })
})

/** 验证运算符与时间窗字面量的拆分与插入行为。 */
describe('运算符与时间窗', () => {
  /** 验证合并在一个条目中的多个比较符会被逐一拆开。 */
  it('⚠ 挤在一格里的比较符要拆开，否则插进去就是语法错误', () => {
    const labels = open()
      .findAll('.ftb-op')
      .map((one) => one.text())
    expect(labels).toEqual(['+', '>', '>=', '<', '<=', "'7d'"])
  })

  /** 验证插入运算符时两侧自动补空格。 */
  it('运算符两侧补空格', async () => {
    const wrapper = open()
    await clickTitled(wrapper, '加')
    expect(payloads(wrapper)[0]?.snippet).toBe(' + ')
  })

  /** 验证插入时间窗字面量时自动加引号。 */
  it('时间窗字面量带引号', async () => {
    const wrapper = open()
    await clickTitled(wrapper, '7 天')
    expect(payloads(wrapper)[0]?.snippet).toBe("'7d'")
  })
})

/** 验证公式库与求值规则区域的展示与插入行为。 */
describe('公式库与规则', () => {
  /** 验证公式库为空时隐藏对应区域。 */
  it('目录给空表时这一栏整段不出现，界面不替后端排期', () => {
    expect(open().text()).not.toContain('公式库')
  })

  /** 验证公式库有数据时展示并支持点击插入调用。 */
  it('目录里有库公式就自动出现，点一下插 @标识()', async () => {
    const wrapper = open({ library: ['tce'] })
    await clickTitled(wrapper, '插入 @tce()')
    expect(payloads(wrapper)[0]).toEqual({ snippet: '@tce()', caret: 5 })
  })

  /** 验证求值规则文本来源于目录配置。 */
  it('求值规则也来自目录，不在前端另抄一份', () => {
    expect(open().text()).toContain('编造的一条规则')
  })
})

/** 验证跨表引用区域的显隐与异常降级行为。 */
describe('跨表引用', () => {
  /** 验证无其他台账时隐藏跨表引用区域。 */
  it('没有别的台账时整段不出现', () => {
    expect(open().text()).not.toContain('跨台账引用')
  })

  /** 验证拉取目标表列失败时保留手动输入提示且不影响本表列展示。 */
  it('⚠ 取不到对方的列只丢跨表引用，其余照常', async () => {
    vi.spyOn(dataset, 'listDatasetTables').mockRejectedValue(new Error('boom'))
    const wrapper = open({ tables: [{ code: 'water', name: '水量台账' }] })
    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'water')
    await flushPromises()
    expect(wrapper.text()).toContain('手动输入跨表引用')
    expect(wrapper.text()).toContain('甲列')
  })
})
