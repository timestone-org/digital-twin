/**
 * @fileoverview 验证信息牌字段列表的行号提示、小数位三档切换、增删调序及状态测点预设契约。
 */
import {
  ALWAYS_VISIBLE,
  type TwinPanel,
  type TwinPanelField,
} from '@dt/twin-config'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PanelFieldList from '@/pages/TwinEditor/components/fields/PanelFieldList.vue'

/**
 * 构造信息牌字段测试对象。
 * @param key 字段键
 * @param over 需要覆盖的字段属性
 */
function fieldOf(
  key: string,
  over: Partial<TwinPanelField> = {},
): TwinPanelField {
  return {
    key,
    label: key,
    unit: '',
    prefix: '',
    decimals: null,
    staticText: '',
    kind: 'text',
    min: 0,
    max: 100,
    levels: [],
    ...over,
  }
}

/**
 * 构造包含指定字段列表的信息牌对象。
 * @param fields 字段列表
 */
function panelOf(fields: TwinPanelField[]): TwinPanel {
  return {
    id: 'p1',
    name: '一号牌',
    subtitle: '',
    footnote: '',
    anchorId: '',
    position: [0, 0, 0],
    offset: [0, 0, 0],
    rotation: [0, 0, 0],
    fields,
    billboard: 'face',
    style: {
      variant: 'card',
      orient: 'center',
      accent: '--accent-primary',
      background: '',
      width: 0,
      height: 0,
      columns: 1,
      density: 'normal',
      scan: false,
      corners: false,
      grid: false,
      fontScale: 1,
      scale: 1,
      animate: false,
      pulse: false,
    },
    visibility: ALWAYS_VISIBLE,
  }
}

/**
 * 挂载信息牌字段列表组件。
 * @param panel 信息牌配置
 * @param rowOffset 可选的全局前置行数偏移
 */
function mountList(panel: TwinPanel, rowOffset?: number) {
  return mount(PanelFieldList, {
    props: rowOffset === undefined ? { panel } : { panel, rowOffset },
  })
}

/** 字段列表组件包装器类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 读取首次写回的字段列表。
 * @param wrapper 组件包装器
 */
function written(wrapper: Wrapper): TwinPanelField[] {
  const events = wrapper.emitted('update:fields')
  if (!events?.[0]) throw new Error('没有写回字段')
  return events[0][0] as TwinPanelField[]
}

/**
 * 按无障碍标签和行号查找按钮。
 * @param wrapper 组件包装器
 * @param label 按钮无障碍标签
 * @param index 目标行下标
 */
function rowButton(wrapper: Wrapper, label: string, index: number) {
  const found = wrapper.findAll(`button[aria-label="${label}"]`)[index]
  if (!found) throw new Error(`未找到第 ${index} 个「${label}」`)
  return found
}

/**
 * 打开常用测点菜单并选择指定预设。
 * @param wrapper 组件包装器
 * @param label 预设菜单项文案
 */
async function pickPreset(wrapper: Wrapper, label: string): Promise<void> {
  await wrapper
    .get('[data-test="panel-field-presets"] button[aria-haspopup="menu"]')
    .trigger('click')
  const item = [...document.body.querySelectorAll('[role="menuitem"]')].find(
    (entry) => entry.textContent?.trim() === label,
  )
  if (item === undefined) throw new Error(`缺少常用测点：${label}`)
  item.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/**
 * 读取最后一次写回的字段列表。
 * @param wrapper 组件包装器
 */
function lastWritten(wrapper: Wrapper): TwinPanelField[] {
  const event = wrapper.emitted<[TwinPanelField[]]>('update:fields')?.at(-1)
  if (event === undefined) throw new Error('没有写回字段')
  return event[0]
}

/** 验证编辑字段键、换序与删行时保留输入框身份。 */
it('编辑字段键后保留当前输入框，交换或删除行时保留剩余字段的身份', async () => {
  const wrapper = mountList(panelOf([fieldOf('left'), fieldOf('right')]))
  const selector = 'input[aria-label="字段键"]'
  const first = wrapper.get(selector)
  await first.setValue('renamed')
  await wrapper.setProps({ panel: panelOf(lastWritten(wrapper)) })
  expect(wrapper.findAll(selector)[0]?.element).toBe(first.element)
  await rowButton(wrapper, '下移字段', 0).trigger('click')
  await wrapper.setProps({ panel: panelOf(lastWritten(wrapper)) })
  expect(wrapper.findAll(selector)[1]?.element).toBe(first.element)
  await rowButton(wrapper, '删除字段', 0).trigger('click')
  await wrapper.setProps({ panel: panelOf(lastWritten(wrapper)) })
  expect(wrapper.get(selector).element).toBe(first.element)
  wrapper.unmount()
})

/** 验证行号及取值键展示契约。 */
describe('行号', () => {
  /** 验证提供前置行数时显示全局行号。 */
  it('给了前置行数就按全局行号标出来', () => {
    const wrapper = mountList(panelOf([fieldOf('a'), fieldOf('b')]), 3)

    expect(wrapper.text()).toContain('第 4 行')
    expect(wrapper.text()).toContain('第 5 行')
  })

  /** 验证未提供前置行数时显示本信息牌内行号。 */
  it('没给前置行数时说清楚这是本牌内序号，不假装知道全局位置', () => {
    const wrapper = mountList(panelOf([fieldOf('a')]))

    expect(wrapper.text()).toContain('本信息牌第 1 行')
  })

  /** 验证面板提示插行会更新后续序号。 */
  it('把「插一行会让后面整体后移」写在面板上', () => {
    const wrapper = mountList(panelOf([fieldOf('a')]))

    expect(wrapper.text()).toContain('更新后续序号')
  })

  /** 验证每行显示含信息牌标识的取值键。 */
  it('每行标出取值键，键里带牌 id', () => {
    const wrapper = mountList(panelOf([fieldOf('temp')]))

    expect(wrapper.text()).toContain('p1::temp')
  })
})

/** 验证小数位保留原始精度与指定数值的切换契约。 */
describe('小数位的三档', () => {
  /** 验证小数位为空时提示保留原始小数位。 */
  it('null 档在界面上写明「保留原始小数位」，不用 0 兼职', () => {
    const wrapper = mountList(panelOf([fieldOf('a')]))

    expect(wrapper.text()).toContain('保留原始小数位')
  })

  /** 验证开启指定小数位开关会写入零。 */
  it('打开开关从 null 变成 0', async () => {
    const wrapper = mountList(panelOf([fieldOf('a')]))
    await rowButton(wrapper, '指定小数位', 0).trigger('click')

    expect(written(wrapper)[0]?.decimals).toBe(0)
  })

  /** 验证关闭指定小数位开关会写回空值。 */
  it('关掉开关变回 null 而不是 0', async () => {
    const wrapper = mountList(panelOf([fieldOf('a', { decimals: 2 })]))
    await rowButton(wrapper, '指定小数位', 0).trigger('click')

    expect(written(wrapper)[0]?.decimals).toBeNull()
  })
})

/** 验证字段增删、调序与预设菜单契约。 */
describe('增删改与调序', () => {
  /** 验证新增字段生成不重复键并默认保留两位小数。 */
  it('添加字段给一个牌内不重名的键', async () => {
    const wrapper = mountList(panelOf([fieldOf('f1'), fieldOf('f2')]))
    const add = wrapper
      .findAll('button')
      .find((item) => item.text().includes('添加字段'))
    if (!add) throw new Error('未找到添加按钮')
    await add.trigger('click')

    const next = written(wrapper)
    expect(next).toHaveLength(3)
    expect(next[2]?.decimals).toBe(2)
    expect(new Set(next.map((field) => field.key)).size).toBe(3)
  })

  /** 验证删除操作仅移除目标行。 */
  it('删除只去掉那一行', async () => {
    const wrapper = mountList(panelOf([fieldOf('a'), fieldOf('b')]))
    await rowButton(wrapper, '删除字段', 0).trigger('click')

    expect(written(wrapper).map((field) => field.key)).toEqual(['b'])
  })

  /** 验证下移操作交换相邻两行顺序。 */
  it('下移换的是顺序，不是内容', async () => {
    const wrapper = mountList(panelOf([fieldOf('a'), fieldOf('b')]))
    await rowButton(wrapper, '下移字段', 0).trigger('click')

    expect(written(wrapper).map((field) => field.key)).toEqual(['b', 'a'])
  })

  /** 验证首行禁止上移且末行禁止下移。 */
  it('首行不能上移、末行不能下移', () => {
    const wrapper = mountList(panelOf([fieldOf('a'), fieldOf('b')]))

    expect(
      rowButton(wrapper, '上移字段', 0).attributes('disabled'),
    ).toBeDefined()
    expect(
      rowButton(wrapper, '下移字段', 1).attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证常用测点菜单支持展开并按预设新增字段。 */
  it('「常用测点」菜单能开、能选，选一项按预设口径加一行', async () => {
    const wrapper = mountList(panelOf([fieldOf('a')]))
    const trigger = wrapper.find(
      '[data-test="panel-field-presets"] button[aria-haspopup="menu"]',
    )
    expect(trigger.exists()).toBe(true)
    expect(trigger.find('.dt-icon').exists()).toBe(true)

    await trigger.trigger('click')
    const item = [
      ...document.body.querySelectorAll<HTMLButtonElement>(
        'button[role="menuitem"]',
      ),
    ].find((entry) => entry.textContent?.includes('温度'))
    if (!item) throw new Error('菜单里没有「温度」')
    item.click()
    await wrapper.vm.$nextTick()

    const next = written(wrapper)
    expect(next).toHaveLength(2)
    expect(next[1]).toMatchObject({ label: '温度', unit: '℃', decimals: 1 })
    wrapper.unmount()
  })

  /** 验证编辑标签会生成新数组且不修改原对象。 */
  it('改标签整份换新数组，不就地改 props', async () => {
    const fields = [fieldOf('a')]
    const wrapper = mountList(panelOf(fields))
    const input = wrapper.find('input[aria-label="标签"]')
    await input.setValue('温度')

    expect(written(wrapper)[0]?.label).toBe('温度')
    expect(fields[0]?.label).toBe('a')
  })
})

/** 验证重复键、静态文本与空态提示契约。 */
describe('看不见的坑写在面板上', () => {
  /** 验证字段键重复时展示告警提示。 */
  it('键重复时报出来：两行会抢同一份实时值', () => {
    const wrapper = mountList(panelOf([fieldOf('t'), fieldOf('t')]))

    expect(wrapper.text()).toContain('字段键重复')
  })

  /** 验证字段键唯一时不显示重复告警。 */
  it('键不重复时不报', () => {
    const wrapper = mountList(panelOf([fieldOf('a'), fieldOf('b')]))

    expect(wrapper.text()).not.toContain('字段键重复')
  })

  /** 验证面板展示静态文本与计算分离的说明。 */
  it('静态文本与常量绑定的区别写在面板上', () => {
    const wrapper = mountList(panelOf([fieldOf('a')]))

    expect(wrapper.text()).toContain('不参与计算')
  })

  /** 验证无字段时展示空状态文案。 */
  it('未配置字段时显示信息牌空状态', () => {
    const wrapper = mountList(panelOf([]))

    expect(wrapper.text()).toContain('尚未配置')
  })
})

/** 验证状态类测点预设的生成与独立编辑契约。 */
describe('状态测点预设', () => {
  /** 验证选择状态预设会立即生成对应的状态字段配置。 */
  it.each([
    {
      label: '运行状态',
      kind: 'status',
      onLabel: '运行',
      offLabel: '停止',
      onTone: 'success',
      offTone: 'neutral',
    },
    {
      label: '开关状态',
      kind: 'switch',
      onLabel: '开启',
      offLabel: '关闭',
      onTone: 'success',
      offTone: 'neutral',
    },
    {
      label: '故障状态',
      kind: 'status',
      onLabel: '故障',
      offLabel: '正常',
      onTone: 'danger',
      offTone: 'success',
    },
  ])(
    '选择$label立即生成对应的状态字段',
    async ({ label, kind, onLabel, offLabel, onTone, offTone }) => {
      const wrapper = mountList(panelOf([]))

      await pickPreset(wrapper, label)

      expect(lastWritten(wrapper)[0]).toMatchObject({
        label,
        kind,
        state: {
          onValue: '1',
          offValue: '0',
          onLabel,
          offLabel,
          unknownLabel: '未知',
          onTone,
          offTone,
        },
      })
      wrapper.unmount()
    },
  )

  /** 验证重复添加的状态预设互不干扰并可独立编辑。 */
  it('重复添加的状态测点可分别配置，编辑一项保留另一项', async () => {
    const wrapper = mountList(panelOf([]))
    await pickPreset(wrapper, '运行状态')
    await wrapper.setProps({ panel: panelOf(lastWritten(wrapper)) })
    await pickPreset(wrapper, '运行状态')
    await wrapper.setProps({ panel: panelOf(lastWritten(wrapper)) })

    await wrapper.get('input[aria-label="状态1文案"]').setValue('主机运行')

    const fields = lastWritten(wrapper)
    expect(fields[0]?.state?.onLabel).toBe('主机运行')
    expect(fields[1]?.state?.onLabel).toBe('运行')
    wrapper.unmount()
  })
})

/** 验证状态显示方式与普通数值显示方式的控件显隐契约。 */
describe('状态显示方式的有效配置', () => {
  /** 验证状态和开关类型仅展示与状态相关的配置控件。 */
  it.each(['status', 'switch'] as const)(
    '%s仅展示字段标识、显示方式与状态配置',
    (kind) => {
      const wrapper = mountList(panelOf([fieldOf('run', { kind })]))

      expect(wrapper.find('input[aria-label="字段键"]').exists()).toBe(true)
      expect(wrapper.find('input[aria-label="标签"]').exists()).toBe(true)
      expect(wrapper.find('button[aria-label="显示方式"]').exists()).toBe(true)
      expect(wrapper.find('input[aria-label="状态1值"]').exists()).toBe(true)
      expect(wrapper.find('input[aria-label="数值前缀"]').exists()).toBe(false)
      expect(wrapper.find('input[aria-label="单位"]').exists()).toBe(false)
      expect(wrapper.find('button[aria-label="指定小数位"]').exists()).toBe(
        false,
      )
      expect(wrapper.find('input[aria-label="静态文本"]').exists()).toBe(false)
      expect(wrapper.text()).not.toContain('静态文本仅用于显示')
      wrapper.unmount()
    },
  )

  /** 验证切换回文本显示方式会保留原有数值格式与静态文本。 */
  it('切回文本恢复原有格式配置与静态文本', async () => {
    const wrapper = mountList(
      panelOf([
        fieldOf('run', {
          kind: 'status',
          prefix: '≈',
          unit: 'kW',
          decimals: 2,
          staticText: '备用',
        }),
      ]),
    )
    expect(wrapper.find('input[aria-label="单位"]').exists()).toBe(false)
    await wrapper.get('button[aria-label="显示方式"]').trigger('click')
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (item) => item.textContent?.trim() === '文本',
    )
    if (option === undefined) throw new Error('缺少文本显示方式')
    option.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    await wrapper.setProps({ panel: panelOf(lastWritten(wrapper)) })

    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="数值前缀"]').element
        .value,
    ).toBe('≈')
    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="单位"]').element.value,
    ).toBe('kW')
    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="小数位"]').element.value,
    ).toBe('2')
    expect(
      wrapper.get<HTMLInputElement>('input[aria-label="静态文本"]').element
        .value,
    ).toBe('备用')
    expect(wrapper.text()).toContain('静态文本仅用于显示')
    wrapper.unmount()
  })

  /** 验证混合字段列表仅对普通字段展示数值格式与静态文本说明。 */
  it('混合字段只为普通字段展示数值格式和静态文本说明', () => {
    const wrapper = mountList(
      panelOf([fieldOf('run', { kind: 'switch' }), fieldOf('power')]),
    )

    expect(wrapper.findAll('input[aria-label="单位"]')).toHaveLength(1)
    expect(wrapper.findAll('input[aria-label="数值前缀"]')).toHaveLength(1)
    expect(wrapper.findAll('input[aria-label="静态文本"]')).toHaveLength(1)
    expect(wrapper.findAll('button[aria-label="指定小数位"]')).toHaveLength(1)
    expect(wrapper.text()).toContain('静态文本仅用于显示')
    wrapper.unmount()
  })
})
