/** @fileoverview 校验数组配置控件的行移动、行内编辑、增删行与行 DOM 身份稳定性。 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { __resetConfigControls } from '@dt/modules'
import { DtHelpTip } from '@dt/ui'

import { installConfigControls } from '@/features/dashboard/configControls'
import ArrayControl from '@/features/dashboard/controls/ArrayControl.vue'

// 测试用数组配置字段定义
const FIELD: ConfigField = {
  key: 'items',
  label: '条目',
  type: 'array',
  itemSchema: [{ key: 'label', label: '名称', type: 'string' }],
  itemLabelKey: 'label',
}

/** 数组行测试数据类型。 */
type Row = Record<string, unknown>

/**
 * 构造仅含名称字段的测试行列表。
 * @param labels 行名称列表
 */
function rows(...labels: string[]): Row[] {
  return labels.map((label) => ({ label }))
}

/**
 * 挂载数组配置控件测试实例。
 * @param value 初始行数据列表
 * @param over 需要覆盖的字段配置
 */
function mountArray(value: Row[], over: Partial<ConfigField> = {}) {
  return mount(ArrayControl, {
    props: { field: { ...FIELD, ...over }, value, depth: 0 },
  })
}

/** 数组控件挂载包装器类型。 */
type Wrapper = ReturnType<typeof mountArray>

/**
 * 获取指定行内匹配无障碍标签的操作按钮。
 * @param wrapper 组件挂载包装器
 * @param at 目标行索引
 * @param label 按钮无障碍标签
 */
function rowButton(wrapper: Wrapper, at: number, label: string) {
  const row = wrapper.findAll('div.rounded.border')[at]
  if (row === undefined) throw new Error(`没有第 ${at} 行`)
  const button = row
    .findAll('button')
    .find((item) => item.attributes('aria-label') === label)
  if (button === undefined) throw new Error(`第 ${at} 行没有「${label}」`)
  return button
}

/**
 * 获取最近一次触发的 update 事件载荷。
 * @param wrapper 组件挂载包装器
 */
function lastUpdate(wrapper: Wrapper): unknown[] {
  const events = wrapper.emitted('update') ?? []
  return events.at(-1) ?? []
}

/**
 * 为指定行元素添加探针属性以跟踪节点复用情况。
 * @param wrapper 组件挂载包装器
 * @param at 目标行索引
 * @param marker 探针标识值
 */
function markRow(wrapper: Wrapper, at: number, marker: string): void {
  const row = wrapper.findAll('div.rounded.border')[at]
  if (row === undefined) throw new Error(`没有第 ${at} 行`)
  row.element.setAttribute('data-probe', marker)
}

/**
 * 读取带指定探针属性的行元素文本内容。
 * @param wrapper 组件挂载包装器
 * @param marker 探针标识值
 */
function probedText(wrapper: Wrapper, marker: string): string | null {
  const found = wrapper.find(`[data-probe="${marker}"]`)
  return found.exists() ? found.text() : null
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 数组行移动行为测试。 */
describe('行移动', () => {
  /** 验证首行禁上移、末行禁下移且中间行均可移动。 */
  it('每行行头有上移与下移，首行禁上移、末行禁下移', () => {
    const wrapper = mountArray(rows('一', '二', '三'))

    expect(
      rowButton(wrapper, 0, '上移数据行').attributes('disabled'),
    ).toBeDefined()
    expect(
      rowButton(wrapper, 0, '下移数据行').attributes('disabled'),
    ).toBeUndefined()
    expect(
      rowButton(wrapper, 2, '下移数据行').attributes('disabled'),
    ).toBeDefined()
    expect(
      rowButton(wrapper, 1, '上移数据行').attributes('disabled'),
    ).toBeUndefined()
  })

  /** 验证下移交换相邻行数据并按离散更新抛出。 */
  it('下移与相邻行交换数据，作为一次离散动作抛出', async () => {
    const wrapper = mountArray(rows('一', '二', '三'))

    await rowButton(wrapper, 0, '下移数据行').trigger('click')

    expect(lastUpdate(wrapper)).toEqual([rows('二', '一', '三'), false])
  })

  /** 验证上移交换相邻行数据并按离散更新抛出。 */
  it('上移同理，方向相反', async () => {
    const wrapper = mountArray(rows('一', '二', '三'))

    await rowButton(wrapper, 2, '上移数据行').trigger('click')

    expect(lastUpdate(wrapper)).toEqual([rows('一', '三', '二'), false])
  })

  /** 验证控件禁用时所有行移动与删除按钮均不可用。 */
  it('整控件禁用时移动与删除全部禁用', () => {
    const wrapper = mount(ArrayControl, {
      props: {
        field: FIELD,
        value: rows('一', '二'),
        depth: 0,
        disabled: true,
      },
    })

    for (const label of ['上移数据行', '下移数据行', '删除数据行']) {
      expect(
        rowButton(wrapper, 1, label).attributes('disabled'),
        label,
      ).toBeDefined()
    }
  })

  /** 验证换位后各行 DOM 节点身份跟随对应数据移动。 */
  it('换位后行的 DOM 身份跟着数据走，不是原地换内容', async () => {
    const wrapper = mountArray(rows('一', '二'))
    markRow(wrapper, 0, 'row-one')

    await rowButton(wrapper, 0, '下移数据行').trigger('click')
    const [next] = lastUpdate(wrapper)
    await wrapper.setProps({ value: next })

    expect(probedText(wrapper, 'row-one')).toContain('一')
    expect(wrapper.findAll('div.rounded.border')[1]?.text()).toContain('一')
  })
})

/** 数组行内编辑行为测试。 */
describe('行内编辑', () => {
  /** 验证行折叠状态随数据行移动且展开折叠不触发配置写入。 */
  it('长列表的初始折叠状态跟随行移动，折叠和展开不写入配置', async () => {
    const wrapper = mountArray(rows('一', '二', '三'))
    /** 查询当前全部行的折叠切换按钮。 */
    const panels = () => wrapper.findAll('button[aria-expanded]')
    expect(
      panels().map((button) => button.attributes('aria-expanded')),
    ).toEqual(['true', 'false', 'false'])
    await panels()[1]?.trigger('click')
    expect(wrapper.emitted('update')).toBeUndefined()
    await rowButton(wrapper, 1, '下移数据行').trigger('click')
    const [next] = lastUpdate(wrapper)
    await wrapper.setProps({ value: next })
    expect(
      panels().map((button) => button.attributes('aria-expanded')),
    ).toEqual(['true', 'false', 'true'])
  })

  /** 验证子字段默认值用于回显且不主动写入配置。 */
  it('子字段缺省值回显到控件，但不提前写进配置', () => {
    const wrapper = mountArray([{}], {
      itemSchema: [
        { key: 'label', label: '名称', type: 'string', default: '未命名' },
      ],
    })

    expect(
      (wrapper.find('input.dt-input__el').element as HTMLInputElement).value,
    ).toBe('未命名')
    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证子字段帮助信息通过问号提示组件展示。 */
  it('子字段帮助使用问号气泡，不在每一行重复铺开', () => {
    const wrapper = mountArray([{}], {
      itemSchema: [
        {
          key: 'label',
          label: '名称',
          type: 'string',
          help: '显示在卡片顶部。',
        },
      ],
    })

    expect(wrapper.text()).not.toContain('显示在卡片顶部。')
    expect(wrapper.findComponent(DtHelpTip).props()).toMatchObject({
      label: '名称说明',
      text: '显示在卡片顶部。',
    })
  })

  /** 验证修改单格仅更新对应行并按连续输入抛出整表。 */
  it('改一格只动那一行，按连续输入抛出整表', async () => {
    const wrapper = mountArray(rows('一', '二'))
    const inputs = wrapper.findAll('input.dt-input__el')

    await inputs[1]?.setValue('二改')

    expect(lastUpdate(wrapper)).toEqual([rows('一', '二改'), true])
  })

  /** 验证非对象脏行数据不会导致控件渲染失败。 */
  it('行数据是脏值（非对象）时照常渲染，不把面板打崩', () => {
    const wrapper = mount(ArrayControl, {
      props: { field: FIELD, value: ['一串字' as unknown as Row], depth: 0 },
    })

    expect(wrapper.findAll('div.rounded.border')).toHaveLength(1)
  })
})

/** 增删行与节点身份对齐测试。 */
describe('删行与 key 对齐', () => {
  /** 验证删除行后其余行的 DOM 节点身份保持不变。 */
  it('删中间一行，其余行的 DOM 身份原地保住', async () => {
    const wrapper = mountArray(rows('一', '二', '三'))
    markRow(wrapper, 1, 'row-two')
    markRow(wrapper, 2, 'row-three')

    await rowButton(wrapper, 0, '删除数据行').trigger('click')
    const [next] = lastUpdate(wrapper)
    expect(next).toEqual(rows('二', '三'))
    await wrapper.setProps({ value: next })

    expect(probedText(wrapper, 'row-two')).toContain('二')
    expect(probedText(wrapper, 'row-three')).toContain('三')
  })

  /** 验证外部整体替换恢复行数后所有行正常渲染。 */
  it('外部整包替换（撤销 / 重做）行数复原时照常渲染，key 按位置续用', async () => {
    const wrapper = mountArray(rows('一', '二', '三'))

    await rowButton(wrapper, 1, '删除数据行').trigger('click')
    await wrapper.setProps({ value: rows('一', '三') })
    await wrapper.setProps({ value: rows('一', '二', '三') })

    const labels = wrapper
      .findAll('div.rounded.border')
      .map((row) => row.text())
    expect(labels[0]).toContain('一')
    expect(labels[1]).toContain('二')
    expect(labels[2]).toContain('三')
  })

  /** 验证新增行不影响既有行的 DOM 节点身份。 */
  it('新增一行不动已有行的 DOM 身份', async () => {
    const wrapper = mountArray(rows('一'))
    markRow(wrapper, 0, 'row-one')

    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('新增一行'))
    await add?.trigger('click')
    const [next] = lastUpdate(wrapper)
    expect(next).toEqual([{ label: '一' }, {}])
    await wrapper.setProps({ value: next })

    expect(probedText(wrapper, 'row-one')).toContain('一')
    expect(wrapper.findAll('div.rounded.border')).toHaveLength(2)
  })
})
