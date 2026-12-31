/**
 * @fileoverview 验证漫游逐段覆盖列表的标题展示、空态提示、秒与毫秒换算及清空移除契约。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinCamera, TwinRoamTour } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { DtHelpTip } from '@dt/ui'
import { describe, expect, it } from 'vitest'

import RoamSegmentFields from '@/pages/TwinEditor/components/fields/RoamSegmentFields.vue'

// 测试用基准配置
const CONFIG = normalizeTwinConfig({
  cameras: [
    { id: 'c1', name: '全景', position: [10, 0, 0] },
    { id: 'c2', name: '俯视', position: [0, 10, 0] },
  ],
})

const CAMERAS: readonly TwinCamera[] = CONFIG.cameras // 测试用视点列表

/**
 * 构造归一化后的漫游配置。
 * @param over 需要覆盖的漫游字段
 */
function makeTour(over: Record<string, unknown> = {}): TwinRoamTour {
  return normalizeTwinConfig({
    roamTour: {
      enabled: true,
      items: ['c1', 'c2'],
      loop: false,
      segmentMs: 2000,
      pauseMs: 1000,
      ...over,
    },
  }).roamTour
}

/**
 * 挂载漫游逐段配置组件。
 * @param tour 初始漫游配置
 */
function mountFields(tour: TwinRoamTour = makeTour()) {
  return mount(RoamSegmentFields, {
    props: {
      tour,
      cameras: CAMERAS,
      maxFlySeconds: 30,
      maxHoldSeconds: 10,
    },
  })
}

/** 漫游逐段配置组件包装器类型。 */
type Wrapper = ReturnType<typeof mountFields>

/**
 * 读取最后一次写回的漫游配置。
 * @param wrapper 组件包装器
 */
function lastTour(wrapper: Wrapper): TwinRoamTour {
  const events = wrapper.emitted('update:tour')
  if (!events?.length) throw new Error('没有整份写回漫游配置')
  return events[events.length - 1]?.[0] as TwinRoamTour
}

/**
 * 按序号查找输入框包装器。
 * @param wrapper 组件包装器
 * @param index 输入框下标
 */
function inputAt(wrapper: Wrapper, index: number) {
  const found = wrapper.findAll('input')[index]
  if (!found) throw new Error(`没有第 ${index} 个输入框`)
  return found
}

/** 验证漫游逐段列表的展示与全局值提示契约。 */
describe('逐段列表', () => {
  /** 验证每行标题展示起始与目标两站名称。 */
  it('一行一段，标题把两站都写出来', () => {
    expect(mountFields().text()).toContain('全景 → 俯视')
  })

  /** 验证开启循环时追加末站返回首站的配置行。 */
  it('循环时多出「末站飞回首站」那一行', () => {
    const wrapper = mountFields(makeTour({ loop: true }))

    expect(wrapper.text()).toContain('俯视 → 全景')
  })

  /** 验证站点不足两个时展示行内空状态提示。 */
  it('站点不够两个时说清没有可飞的段', () => {
    const wrapper = mountFields(makeTour({ items: ['c1'] }))

    const empty = wrapper.get('.dt-empty--inline')
    expect(empty.text()).toContain('至少添加两个站点')
    expect(empty.find('svg').exists()).toBe(false)
  })

  /** 验证未覆盖时输入框为空并提示当前全局时长。 */
  it('没配覆盖时输入框是空的，并提示用的是全局值', () => {
    const wrapper = mountFields()

    expect(inputAt(wrapper, 0).element.value).toBe('')
    const tips = wrapper.findAllComponents(DtHelpTip)
    expect(tips.map((tip) => tip.props('label'))).toEqual([
      '全景 → 俯视 飞行时长说明',
      '全景 → 俯视 到站停留说明',
    ])
    expect(tips[0]?.props('text')).toContain('2 秒')
    expect(tips[1]?.props('text')).toContain('1 秒')
    expect(wrapper.find('.dt-field__hint').exists()).toBe(false)
  })
})

/** 验证逐段时长覆盖的写入、回显与清空契约。 */
describe('写回覆盖', () => {
  /** 验证输入飞行秒数会换算为毫秒写入对应段覆盖。 */
  it('填了飞行秒数就落成这一段的覆盖', async () => {
    const wrapper = mountFields()
    const input = inputAt(wrapper, 0)

    await input.setValue('5')
    await input.trigger('blur')

    expect(lastTour(wrapper).segmentSettings.c1).toEqual({
      segmentMs: 5000,
      pauseMs: null,
    })
  })

  /** 验证到站停留时间写入起始站对应的覆盖项。 */
  it('停留配在起始站那一条上', async () => {
    const wrapper = mountFields()
    const input = inputAt(wrapper, 1)

    await input.setValue('3')
    await input.trigger('blur')

    expect(lastTour(wrapper).segmentSettings.c1).toEqual({
      segmentMs: null,
      pauseMs: 3000,
    })
  })

  /** 验证已有毫秒覆盖值会按秒回显。 */
  it('已有覆盖时按秒回显', () => {
    const wrapper = mountFields(
      makeTour({ segmentSettings: { c1: { segmentMs: 700 } } }),
    )

    expect(inputAt(wrapper, 0).element.value).toBe('0.7')
  })

  /** 验证清空某段最后一项覆盖时会移除整条记录。 */
  it('清空最后一项时整条覆盖被删掉', async () => {
    const wrapper = mountFields(
      makeTour({ segmentSettings: { c1: { segmentMs: 700 } } }),
    )
    const input = inputAt(wrapper, 0)

    await input.setValue('')
    await input.trigger('blur')

    expect(lastTour(wrapper).segmentSettings).toEqual({})
  })

  /** 验证仅清空一项覆盖时保留同段另一项配置。 */
  it('只清一项时另一项的覆盖还在', async () => {
    const wrapper = mountFields(
      makeTour({
        segmentSettings: { c1: { segmentMs: 700, pauseMs: 400 } },
      }),
    )
    const input = inputAt(wrapper, 0)

    await input.setValue('')
    await input.trigger('blur')

    expect(lastTour(wrapper).segmentSettings.c1).toEqual({
      segmentMs: null,
      pauseMs: 400,
    })
  })
})
