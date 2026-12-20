/**
 * @fileoverview 信息牌显示方式的绑定提示、量程诊断、趋势与阈值配置契约。
 */
import type { TwinPanelField } from '@dt/twin-config'
import { DtNumberInput, DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import PanelFieldGraph from '@/pages/TwinEditor/components/fields/PanelFieldGraph.vue'

/**
 * 构造信息牌字段测试对象。
 * @param over 需要覆盖的字段属性
 */
function fieldOf(over: Partial<TwinPanelField> = {}): TwinPanelField {
  return {
    key: 'f1',
    label: '温度',
    unit: '℃',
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
 * 挂载信息牌图形显示方式配置组件。
 * @param field 初始字段配置
 */
function mountGraph(field: TwinPanelField) {
  return mount(PanelFieldGraph, { props: { field } })
}

/** 图形显示方式配置组件包装器类型。 */
type Wrapper = ReturnType<typeof mountGraph>

/**
 * 读取首次向外发出的字段补丁。
 * @param wrapper 组件包装器
 */
function patchOf(wrapper: Wrapper): Partial<TwinPanelField> {
  const events = wrapper.emitted('update')
  if (!events?.[0]) throw new Error('没有写回字段')
  return events[0][0] as Partial<TwinPanelField>
}

/**
 * 按无障碍标签查找下拉组件。
 * @param wrapper 组件包装器
 * @param label 下拉无障碍标签
 */
function selectByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAllComponents(DtSelect)
    .find((item) => item.props('ariaLabel') === label)
  if (!found) throw new Error(`未找到下拉：${label}`)
  return found
}

/**
 * 在指定标签的数字输入框中输入文本并提交变更。
 * @param wrapper 组件包装器
 * @param label 输入框标签
 * @param text 待输入的文本
 */
async function typeNumber(
  wrapper: Wrapper,
  label: string,
  text: string,
): Promise<void> {
  const found = wrapper
    .findAll('input')
    .find(
      (item) =>
        item.attributes('aria-label') === label ||
        wrapper.find(`label[for="${item.attributes('id') ?? ''}"]`).text() ===
          label,
    )
  if (!found) throw new Error(`未找到数字框：${label}`)
  await found.setValue(text)
  await found.trigger('change')
}

/** 验证显示方式选项与切换提示契约。 */
describe('显示方式', () => {
  /** 验证下拉框包含全部十种显示方式。 */
  it('十种显示方式都列在下拉里', () => {
    const wrapper = mountGraph(fieldOf())

    expect(selectByLabel(wrapper, '显示方式').props('options')).toHaveLength(10)
  })

  /** 验证选择显示方式会发出对应补丁。 */
  it('选一档写回 kind', async () => {
    const wrapper = mountGraph(fieldOf())

    await selectByLabel(wrapper, '显示方式').setValue('gauge')

    expect(patchOf(wrapper)).toEqual({ kind: 'gauge' })
  })

  /** 验证无效显示方式值不会触发更新。 */
  it('对不上任何一档的值当没改', async () => {
    const wrapper = mountGraph(fieldOf())

    await selectByLabel(wrapper, '显示方式').setValue('radar')

    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证界面说明切换显示方式不影响绑定关系。 */
  it('写明换显示方式不会让绑定错位', () => {
    expect(mountGraph(fieldOf()).text()).toContain(
      '切换显示方式不改变数据绑定关系',
    )
  })
})

/** 验证量程输入显隐、写回与颠倒诊断契约。 */
describe('量程', () => {
  /** 验证非量程显示方式隐藏量程输入框。 */
  it('不吃量程的显示方式不给量程输入', () => {
    const wrapper = mountGraph(fieldOf({ kind: 'text' }))

    expect(
      wrapper
        .findAllComponents(DtNumberInput)
        .some((item) => item.props('label') === '量程上限'),
    ).toBe(false)
  })

  /** 验证修改量程上下限会发出对应补丁。 */
  it('吃量程的显示方式给上下限两个输入，改了各写各的', async () => {
    const wrapper = mountGraph(fieldOf({ kind: 'bar' }))

    await typeNumber(wrapper, '量程上限', '250')

    expect(patchOf(wrapper)).toEqual({ max: 250 })
  })

  /** 验证清空量程输入会写回零值。 */
  it('清空量程输入时按 0 写回，不写 undefined', async () => {
    const wrapper = mountGraph(fieldOf({ kind: 'bar' }))

    await typeNumber(wrapper, '量程下限', '')

    expect(patchOf(wrapper)).toEqual({ min: 0 })
  })

  /** 验证量程颠倒时显示降级为纯文本的提示。 */
  it('量程颠倒时当场说会以纯文本显示', () => {
    const wrapper = mountGraph(fieldOf({ kind: 'gauge', min: 80, max: 20 }))

    expect(wrapper.text()).toContain('以纯文本显示')
  })

  /** 验证量程正常时不显示颠倒提示。 */
  it('量程正常时不报这一句', () => {
    const wrapper = mountGraph(fieldOf({ kind: 'gauge', min: 0, max: 100 }))

    expect(wrapper.text()).not.toContain('以纯文本显示')
  })

  /** 验证非量程显示方式忽略颠倒量程且不提示。 */
  it('不吃量程的显示方式配着颠倒的量程也不报', () => {
    const wrapper = mountGraph(fieldOf({ kind: 'text', min: 80, max: 20 }))

    expect(wrapper.text()).not.toContain('以纯文本显示')
  })
})

/** 验证趋势序列显示方式的说明提示契约。 */
describe('走势序列', () => {
  /** 验证趋势线与柱群提示不加载历史数据。 */
  it('趋势线与柱群写明不加载历史数据', () => {
    for (const kind of ['sparkline', 'bars'] as const) {
      expect(mountGraph(fieldOf({ kind })).text()).toContain('不加载历史数据')
    }
  })

  /** 验证其他显示方式不显示历史数据提示。 */
  it('别的显示方式不说这一句', () => {
    expect(mountGraph(fieldOf({ kind: 'bar' })).text()).not.toContain(
      '不加载历史数据',
    )
  })
})

/** 验证阈值档增删改、上限与多档提示契约。 */
describe('阈值档', () => {
  /**
   * 查找添加阈值档按钮。
   * @param wrapper 组件包装器
   */
  function addButton(wrapper: Wrapper) {
    const found = wrapper
      .findAll('button')
      .find((item) => item.text().includes('添加阈值档'))
    if (!found) throw new Error('未找到添加阈值档的按钮')
    return found
  }

  /** 验证添加阈值档会生成默认预警档位。 */
  it('加一档给一个档内不重名的 id，缺省是预警色', async () => {
    const wrapper = mountGraph(fieldOf({ kind: 'bar', max: 120 }))

    await addButton(wrapper).trigger('click')

    expect(patchOf(wrapper)).toEqual({
      levels: [{ id: 'level-1', at: 120, tone: 'warning' }],
    })
  })

  /** 验证新增阈值档的标识不与已有档位冲突。 */
  it('已有档时新档的 id 不与它们撞', async () => {
    const wrapper = mountGraph(
      fieldOf({ levels: [{ id: 'level-2', at: 60, tone: 'warning' }] }),
    )

    await addButton(wrapper).trigger('click')

    expect(patchOf(wrapper).levels?.[1]?.id).toBe('level-3')
  })

  /** 验证修改阈值数值仅更新目标档位。 */
  it('改阈值只动那一档', async () => {
    const wrapper = mountGraph(
      fieldOf({
        levels: [
          { id: 'a', at: 60, tone: 'warning' },
          { id: 'b', at: 90, tone: 'danger' },
        ],
      }),
    )

    await typeNumber(wrapper, '阈值', '70')

    expect(patchOf(wrapper).levels).toEqual([
      { id: 'a', at: 70, tone: 'warning' },
      { id: 'b', at: 90, tone: 'danger' },
    ])
  })

  /** 验证修改阈值颜色仅更新目标档位。 */
  it('改档位颜色只动那一档', async () => {
    const wrapper = mountGraph(
      fieldOf({ levels: [{ id: 'a', at: 60, tone: 'warning' }] }),
    )

    await selectByLabel(wrapper, '档位颜色').setValue('danger')

    expect(patchOf(wrapper).levels).toEqual([
      { id: 'a', at: 60, tone: 'danger' },
    ])
  })

  /** 验证无效颜色值不会触发更新。 */
  it('对不上任何一档色的值当没改', async () => {
    const wrapper = mountGraph(
      fieldOf({ levels: [{ id: 'a', at: 60, tone: 'warning' }] }),
    )

    await selectByLabel(wrapper, '档位颜色').setValue('紫')

    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证删除阈值档按标识移除目标项。 */
  it('删一档按 id 删，不按下标', async () => {
    const wrapper = mountGraph(
      fieldOf({
        levels: [
          { id: 'a', at: 60, tone: 'warning' },
          { id: 'b', at: 90, tone: 'danger' },
        ],
      }),
    )
    const remove = wrapper
      .findAll('button')
      .filter((item) => item.attributes('aria-label') === '删除阈值档')

    await remove[0]?.trigger('click')

    expect(patchOf(wrapper).levels).toEqual([
      { id: 'b', at: 90, tone: 'danger' },
    ])
  })

  /** 验证达到阈值档上限时隐藏添加按钮。 */
  it('到了上限就不再给添加按钮', () => {
    const levels = Array.from({ length: 6 }, (_, index) => ({
      id: `l${index}`,
      at: index * 10,
      tone: 'warning' as const,
    }))
    const wrapper = mountGraph(fieldOf({ levels }))

    expect(
      wrapper
        .findAll('button')
        .some((item) => item.text().includes('添加阈值档')),
    ).toBe(false)
  })

  /** 验证存在多档阈值时提示按最高阈值取值。 */
  it('多于一档时写明取的是阈值最大的那一档', () => {
    const wrapper = mountGraph(
      fieldOf({
        levels: [
          { id: 'a', at: 60, tone: 'warning' },
          { id: 'b', at: 90, tone: 'danger' },
        ],
      }),
    )

    expect(wrapper.text()).toContain('采用最高阈值对应的颜色')
  })

  /** 验证仅有一档阈值时不显示最高阈值提示。 */
  it('只有一档时不啰嗦这一句', () => {
    const wrapper = mountGraph(
      fieldOf({ levels: [{ id: 'a', at: 60, tone: 'warning' }] }),
    )

    expect(wrapper.text()).not.toContain('采用最高阈值对应的颜色')
  })
})
