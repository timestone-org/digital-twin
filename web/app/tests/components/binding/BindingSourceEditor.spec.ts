/** @fileoverview 绑定来源编辑器契约测试，覆盖实时点位、常量、派生、历史序列、分桶口径与来源分支显式渲染。 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import type {
  BindingPayload,
  BindingSourceKind,
  BindingSpec,
  CollectAggregate,
  DtSelectOption,
} from '@dt/contracts'
import { BINDING_SOURCE_KINDS } from '@dt/contracts'
import { DtHelpTip, DtInput, DtSelect } from '@dt/ui'

import BindingSourceEditor from '@/components/binding/BindingSourceEditor.vue'
import DatasetRefField from '@/components/binding/DatasetRefField.vue'
import { TREND_BUCKET_AUTO } from '@/features/trend/trendBucket'

vi.mock('@/api/dataset', () => ({
  listDatasetTables: () => Promise.resolve({ items: [] }),
}))

vi.mock('@/api/collect', () => ({
  listPoints: () =>
    Promise.resolve({ items: [], page: 1, size: 200, total: 0 }),
  getSource: () => Promise.reject(new Error('未接')),
}))

/**
 * 构造一条绑定测试记录。
 * @param over 需要覆盖的绑定字段
 */
function binding(over: Partial<BindingPayload> = {}): BindingPayload {
  return {
    id: 'b1',
    nodeId: 'n1',
    fieldKey: 'value',
    sourceKind: 'static',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  }
}

/**
 * 构造指定数据类型的测试槽位声明。
 * @param dataType 槽位数据类型
 */
function spec(dataType: BindingSpec['dataType']): BindingSpec {
  return { key: 'value', label: '数值', dataType }
}

/**
 * 挂载绑定来源编辑器组件。
 * @param current 当前绑定记录
 * @param dataType 槽位数据类型
 * @param siblingKeys 可引用的同级槽位键列表
 */
function mountEditor(
  current: BindingPayload,
  dataType: BindingSpec['dataType'] = 'string',
  siblingKeys: string[] = [],
) {
  return mount(BindingSourceEditor, {
    props: { spec: spec(dataType), binding: current, siblingKeys },
  })
}

/**
 * 获取编辑器最近一次写回的绑定记录。
 * @param wrapper 编辑器挂载包装器
 */
function written(wrapper: ReturnType<typeof mountEditor>): BindingPayload {
  const events = wrapper.emitted('write') ?? []
  return (events.at(-1)?.[0] ?? binding()) as BindingPayload
}

/** 实时点位来源编辑契约。 */
describe('实时点位', () => {
  /** 验证未选择点位时展示提示并支持触发选择事件。 */
  it('还没挑点时说清楚，挑点键抛 pick', async () => {
    const wrapper = mountEditor(binding({ sourceKind: 'opcua' }))

    expect(wrapper.text()).toContain('尚未选择点位')
    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('选择点位'))
      ?.trigger('click')

    expect(wrapper.emitted('pick')).toHaveLength(1)
  })

  /** 验证已选择点位时展示点位身份。 */
  it('挑过点之后把点位身份显示出来', () => {
    const wrapper = mountEditor(
      binding({ sourceKind: 'opcua', nodeKey: 's1:temp' }),
    )

    expect(wrapper.text()).toContain('s1:temp')
  })
})

/** 常量来源编辑契约。 */
describe('常量', () => {
  /** 验证数值槽输入写回数值类型。 */
  it('数值槽用数字输入，写回去的是数', async () => {
    const wrapper = mountEditor(binding(), 'number')

    await wrapper.find('.dt-number__el').setValue('12')

    expect(written(wrapper).staticValueJson).toBe(12)
  })

  /** 验证清空数值槽写回空值而非零。 */
  it('清空数值写回 null，而不是 0', async () => {
    const wrapper = mountEditor(binding({ staticValueJson: 12 }), 'number')

    await wrapper.find('.dt-number__el').setValue('')

    expect(written(wrapper).staticValueJson).toBeNull()
  })

  /** 验证布尔槽切换关闭时写回 false。 */
  it('布尔槽用开关，关掉写回 false 而不是没配', async () => {
    const wrapper = mountEditor(binding({ staticValueJson: true }), 'boolean')

    await wrapper.find('button[role="switch"]').trigger('click')

    expect(written(wrapper).staticValueJson).toBe(false)
  })

  /** 验证文本槽清空时保留空字符串取值。 */
  it('文本槽写回字符串，空串也是合法取值', async () => {
    const wrapper = mountEditor(binding({ staticValueJson: '甲' }))

    await wrapper.find('.dt-input__el').setValue('')

    expect(written(wrapper).staticValueJson).toBe('')
  })
})

/** 派生来源编辑契约。 */
describe('派生', () => {
  /** 验证切换运算符时保留已选输入列表。 */
  it('挑运算符时保留已选的输入', async () => {
    const wrapper = mountEditor(
      binding({
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['a'] },
      }),
      'number',
      ['a', 'b'],
    )

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'avg')
    await wrapper.vm.$nextTick()

    expect(written(wrapper).computeJson).toEqual({ op: 'avg', inputs: ['a'] })
  })

  /** 验证未知运算符不会触发写回。 */
  it('认不出的运算符不写回去', async () => {
    const wrapper = mountEditor(
      binding({
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: [] },
      }),
      'number',
    )

    wrapper.findComponent(DtSelect).vm.$emit('update:modelValue', 'nope')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('write')).toBeUndefined()
  })

  /** 验证勾选与取消同级槽位时同步更新输入列表。 */
  it('勾一个同级槽把它加进输入，取消勾选就移出去', async () => {
    const wrapper = mountEditor(
      binding({
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: [] },
      }),
      'number',
      ['a', 'b'],
    )
    const boxes = wrapper.findAll('input[type="checkbox"]')

    await boxes[0]?.setValue(true)
    expect(written(wrapper).computeJson?.inputs).toEqual(['a'])

    await wrapper.setProps({
      binding: binding({
        sourceKind: 'computed',
        computeJson: { op: 'sum', inputs: ['a'] },
      }),
    })
    await wrapper.findAll('input[type="checkbox"]')[0]?.setValue(false)

    expect(written(wrapper).computeJson?.inputs).toEqual([])
  })
})

/** 历史序列与台账窗口编辑契约。 */
describe('历史序列', () => {
  /** 验证编辑自然日台账的窗口、时区与列身份时保留其余字段。 */
  it('自然日台账编辑窗口、时区和列身份时保留其余日期约束', async () => {
    const current = binding({
      sourceKind: 'dataset',
      detailJson: {
        datasetKey: 'ds:demo_heat_recovery:输入',
        range: { lastWindow: 'today' },
        timezone: 'Asia/Shanghai',
      },
    })
    const wrapper = mountEditor(current)
    const timezone = wrapper
      .findAllComponents(DtInput)
      .find((input) => input.props('label') === '自然日时区')
    expect(timezone?.props('modelValue')).toBe('Asia/Shanghai')
    timezone?.vm.$emit('update:modelValue', 'UTC')
    expect(written(wrapper).detailJson).toEqual({
      datasetKey: 'ds:demo_heat_recovery:输入',
      range: { lastWindow: 'today' },
      timezone: 'UTC',
    })
    wrapper
      .findComponent(DatasetRefField)
      .vm.$emit('pick', 'ds:demo_heat_recovery:输出')
    expect(written(wrapper).detailJson).toEqual({
      datasetKey: 'ds:demo_heat_recovery:输出',
      range: { lastWindow: 'today' },
      timezone: 'Asia/Shanghai',
    })
    await wrapper.find('.dt-input__el').setValue('7d')
    expect(written(wrapper).detailJson).toEqual({
      datasetKey: 'ds:demo_heat_recovery:输入',
      range: { lastWindow: '7d' },
      timezone: 'Asia/Shanghai',
    })
  })

  /** 验证清空自然日时区时移除字段且输入框保持为空。 */
  it('清空自然日时区就是跟随缺省：输入框留空，不被立刻填回 Asia/Shanghai', async () => {
    const wrapper = mountEditor(
      binding({
        sourceKind: 'dataset',
        detailJson: {
          datasetKey: 'ds:demo_heat_recovery:输入',
          range: { lastWindow: 'today' },
          timezone: 'UTC',
        },
      }),
    )
    /** 查找自然日时区输入框组件。 */
    const timezoneInput = () =>
      wrapper
        .findAllComponents(DtInput)
        .find((input) => input.props('label') === '自然日时区')

    timezoneInput()?.vm.$emit('update:modelValue', '')
    const next = written(wrapper)
    expect(next.detailJson).toEqual({
      datasetKey: 'ds:demo_heat_recovery:输入',
      range: { lastWindow: 'today' },
    })
    await wrapper.setProps({ binding: next })

    expect(timezoneInput()?.props('modelValue')).toBe('')
    expect(timezoneInput()?.props('error')).toBeUndefined()
  })

  /** 验证相对时间范围示例仅在帮助提示中展示。 */
  it('相对时间范围的格式示例仅在问号说明中显示', () => {
    const wrapper = mountEditor(
      binding({
        sourceKind: 'archive',
        detailJson: { nodeKey: 's1:temp', range: { lastWindow: '1h' } },
      }),
    )
    const help = wrapper
      .findAllComponents(DtHelpTip)
      .find((item) => item.props('label') === '相对时间范围说明')

    expect(wrapper.text()).toContain('相对时间范围')
    expect(wrapper.text()).not.toContain('例如 1h 或 7d')
    expect(help?.props('text')).toContain('例如 1h 或 7d')
  })

  /** 验证修改相对时间窗时保留原有点位身份。 */
  it('改相对窗时把点位身份一起带上，不把它丢掉', async () => {
    const wrapper = mountEditor(
      binding({
        sourceKind: 'archive',
        detailJson: { nodeKey: 's1:temp', range: { lastWindow: '1h' } },
      }),
    )

    await wrapper.find('.dt-input__el').setValue('7d')

    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:temp',
      range: { lastWindow: '7d' },
    })
  })

  /** 验证未选择点位时点击选择按钮抛出 pick 事件。 */
  it('还没挑点时挑点键照样抛 pick', async () => {
    const wrapper = mountEditor(binding({ sourceKind: 'archive' }))

    expect(wrapper.text()).toContain('尚未选择点位')
    await wrapper
      .findAll('button')
      .find((item) => item.text().includes('选择点位'))
      ?.trigger('click')

    expect(wrapper.emitted('pick')).toHaveLength(1)
  })
})

/** 分桶取数口径编辑契约。 */
describe('分桶取数口径', () => {
  /** 分桶取数口径与相对时间窗配置。 */
  interface Bucketing {
    interval?: string
    aggregate?: CollectAggregate
    timezone?: string
    lastWindow?: string
  }

  /**
   * 获取当前聚合间隔下拉选项列表。
   * @param wrapper 编辑器挂载包装器
   */
  function bucketOptions(
    wrapper: ReturnType<typeof mountEditor>,
  ): readonly DtSelectOption[] {
    const raw: unknown = wrapper
      .findAllComponents(DtSelect)[0]
      ?.props('options')
    return raw as readonly DtSelectOption[]
  }

  /**
   * 构造点位历史来源的绑定测试记录。
   * @param over 可选的分桶口径与时间窗覆盖项
   */
  function archive(over: Bucketing = {}): BindingPayload {
    const { lastWindow = '24h', ...bucketing } = over
    return binding({
      sourceKind: 'archive',
      detailJson: { nodeKey: 's1:t1', range: { lastWindow }, ...bucketing },
    })
  }

  /** 验证点位历史展示聚合字段标签及问号说明。 */
  it('点位历史与趋势分析使用相同的聚合字段名称，并提供问号说明', () => {
    const wrapper = mountEditor(archive())
    const tips = wrapper.findAllComponents(DtHelpTip)
    for (const label of ['聚合间隔', '聚合方式']) {
      expect(wrapper.text()).toContain(label)
      expect(wrapper.find(`[aria-label="${label}"]`).exists()).toBe(true)
      const tip = tips.find((item) => item.props('label') === `${label}说明`)
      expect(tip?.props('text')).toContain('时间段')
    }
  })

  /** 验证仅点位历史来源渲染分桶配置项。 */
  it('只有点位历史来源显示三项分桶配置', () => {
    const withBucketing = BINDING_SOURCE_KINDS.filter((kind) => {
      const text = mountEditor(binding({ sourceKind: kind })).text()
      return (
        text.includes('聚合间隔') ||
        text.includes('聚合方式') ||
        text.includes('分桶时区')
      )
    })

    expect(withBucketing).toEqual(['archive'])
  })

  /** 验证未配置分桶口径时默认选中自动间隔与默认聚合。 */
  it('没配过时桶宽停在自动档、聚合档停在跟服务端缺省走', () => {
    const wrapper = mountEditor(archive())

    expect(wrapper.text()).toContain('自动（10 分钟）')
    expect(wrapper.text()).toContain('默认（平均值）')
  })

  /** 验证选择聚合间隔时保留已有聚合方式。 */
  it('挑一档桶宽写进取数说明，已配的聚合档一起带上', async () => {
    const wrapper = mountEditor(archive({ aggregate: 'max' }))

    wrapper.findAllComponents(DtSelect)[0]?.vm.$emit('update:modelValue', '15m')
    await wrapper.vm.$nextTick()

    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
      interval: '15m',
      aggregate: 'max',
    })
  })

  /** 验证选择自动间隔时从配置中移除间隔字段。 */
  it('挑自动档写成没有这个键，而不是存一个 auto 进去', async () => {
    const wrapper = mountEditor(archive({ interval: '15m' }))

    wrapper
      .findAllComponents(DtSelect)[0]
      ?.vm.$emit('update:modelValue', TREND_BUCKET_AUTO)
    await wrapper.vm.$nextTick()

    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
    })
  })

  /** 验证选择聚合方式时保留已有聚合间隔。 */
  it('挑一档聚合写进取数说明，已配的桶宽一起带上', async () => {
    const wrapper = mountEditor(archive({ interval: '15m' }))

    wrapper.findAllComponents(DtSelect)[1]?.vm.$emit('update:modelValue', 'sum')
    await wrapper.vm.$nextTick()

    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
      interval: '15m',
      aggregate: 'sum',
    })
  })

  /** 验证选择默认聚合移除字段且非法档位不触发写回。 */
  it('挑「默认」写成没有这个键；认不出的档位同样不写', async () => {
    const wrapper = mountEditor(archive({ aggregate: 'max' }))
    const selects = wrapper.findAllComponents(DtSelect)

    selects[1]?.vm.$emit('update:modelValue', '')
    await wrapper.vm.$nextTick()
    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
    })

    selects[1]?.vm.$emit('update:modelValue', 'avgg')
    await wrapper.vm.$nextTick()
    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
    })
  })

  /** 验证修改相对时间窗时保留已有聚合间隔与聚合方式。 */
  it('改相对窗时把桶宽与聚合档一起带回去', async () => {
    const wrapper = mountEditor(archive({ interval: '15m', aggregate: 'max' }))

    await wrapper.find('.dt-input__el').setValue('7d')

    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '7d' },
      interval: '15m',
      aggregate: 'max',
    })
  })

  /** 验证分桶时区可编辑并提供对应说明提示。 */
  it('分桶时区可编辑，并提示与日历模块使用同一时区', async () => {
    const wrapper = mountEditor(archive({ timezone: 'Asia/Shanghai' }))
    const timezoneHelp = wrapper
      .findAllComponents(DtHelpTip)
      .find((item) => item.props('label') === '分桶时区说明')

    expect(wrapper.text()).toContain('分桶时区')
    expect(timezoneHelp?.props('text')).toContain('日历热力模块')
    await wrapper.findAll('.dt-input__el')[1]?.setValue('UTC')

    expect(written(wrapper).detailJson).toEqual({
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
      timezone: 'UTC',
    })
  })

  /** 验证无效分桶时区显示错误提示并关联输入框无障碍属性。 */
  it('无效分桶时区就地报错并关联到输入框', () => {
    const wrapper = mountEditor(archive({ timezone: 'Mars/Olympus' }))
    const input = wrapper.get('input[aria-label="分桶时区"]')
    const error = wrapper.get('[role="alert"]')

    expect(error.text()).toContain('有效的 IANA 时区')
    expect(input.attributes('aria-invalid')).toBe('true')
    expect(input.attributes('aria-describedby')).toBe(error.attributes('id'))
  })

  /** 验证带空白时区判定无效且编辑其它字段时自动规范化。 */
  it('带首尾空格的时区判为无效，修改其它字段时会规范化', async () => {
    const wrapper = mountEditor(archive({ timezone: ' Asia/Shanghai ' }))

    expect(wrapper.get('[role="alert"]').text()).toContain('有效的 IANA 时区')
    await wrapper.findAll('.dt-input__el')[0]?.setValue('7d')

    expect(written(wrapper).detailJson).toMatchObject({
      range: { lastWindow: '7d' },
      timezone: 'Asia/Shanghai',
    })
  })

  /** 验证一年时间窗下日桶与半日桶可选而过细桶禁用。 */
  it('⚠ 一年窗下日桶必须选得动：够不着的判据是切几段，不是一次问得下几个桶', () => {
    const wrapper = mountEditor(archive({ lastWindow: '365d' }))
    /**
     * 按值查找聚合间隔下拉选项。
     * @param value 间隔选项值
     */
    const at = (value: string): DtSelectOption | undefined =>
      bucketOptions(wrapper).find((one) => one.value === value)

    expect(at(TREND_BUCKET_AUTO)?.disabled).toBe(false)
    expect(at('1d')?.disabled).toBe(false)
    expect(at('12h')?.disabled).toBe(false)
    expect(at('1h')?.disabled).toBe(true)
    expect(at('1s')?.disabled).toBe(true)
  })

  /** 验证自动聚合间隔随相对时间窗变化而调整。 */
  it('桶宽档位跟着相对窗走，而不是一张固定的表', async () => {
    const wrapper = mountEditor(archive())
    expect(wrapper.text()).toContain('自动（10 分钟）')

    await wrapper.setProps({ binding: archive({ lastWindow: '1h' }) })

    expect(wrapper.text()).toContain('自动（30 秒）')
  })
})

/** 绑定来源分支显式渲染契约。 */
describe('来源逐档显式', () => {
  /** 验证全部已登记绑定来源均可渲染出表单。 */
  it('每一种登记过的来源都画得出自己的表单', () => {
    const blank = BINDING_SOURCE_KINDS.filter((kind) => {
      const wrapper = mountEditor(binding({ sourceKind: kind }))
      const text = wrapper.text()
      const hasControl = wrapper.findAll('input, button, select').length > 0
      return !hasControl && text.trim() === ''
    })

    expect(blank).toEqual([])
  })

  /** 验证未知绑定来源显示明确错误提示。 */
  it('没登记过的来源响亮报错，而不是画成别的来源', () => {
    const wrapper = mountEditor(
      binding({ sourceKind: 'mqtt' as BindingSourceKind }),
    )

    expect(wrapper.text()).toContain('未识别绑定来源')
  })
})
