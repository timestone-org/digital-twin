/**
 * @fileoverview 2D 孪生编辑器实时读数订阅、状态分档与绑定读取器的单元测试。
 */
import type {
  BindingView,
  PointSample,
  PointValueListener,
} from '@dt/contracts'
import { __resetProviders } from '@dt/datasources'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'

import {
  TWIN_2D_LIVE_STATE_TEXT,
  useTwin2dLiveValues,
} from '@/pages/Twin2dEditor/scripts/useTwin2dLiveValues'

const subscribed: string[] = []
const dropped: string[] = []
/** 触发模拟点位样本推送的当前监听器回调。 */
let emit: PointValueListener = () => undefined
const connectionState = ref('open')

vi.mock('@/composables/useRealtimeChannel', () => ({
  /** 返回记录订阅与退订主题的实时通道桩对象。 */
  useRealtimeChannel: () => ({
    connectionState,
    /** 记录订阅主题并返回对应退订函数。 */
    subscribe: (topic: string) => {
      subscribed.push(topic)
      return () => {
        dropped.push(topic)
      }
    },
  }),
}))

vi.mock('@/runtime/pointStream', () => ({
  /** 构造将通道订阅与点位回调直接对接的订阅工厂桩。 */
  createPointSubscribe:
    (
      channel: { subscribe: (topic: string) => () => void },
      topicOf: () => string | null,
    ) =>
    (_keys: readonly string[], onValue: PointValueListener) => {
      const topic = topicOf()
      if (topic === null) return () => undefined
      emit = onValue
      return channel.subscribe(topic)
    },
}))

/**
 * 构造一条实时点位绑定视图夹具。
 * @param fieldKey 绑定字段键
 * @param nodeKey 点位标识
 */
function point(fieldKey: string, nodeKey: string): BindingView {
  return {
    id: fieldKey,
    fieldKey,
    sourceKind: 'opcua',
    nodeKey,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
  }
}

// 示例静态常量绑定
const CONSTANT: BindingView = {
  id: 'c1',
  fieldKey: 'nodeValues[1].value',
  sourceKind: 'static',
  nodeKey: null,
  staticValueJson: 42,
  computeJson: null,
  transformJson: null,
  detailJson: null,
}

const NODE_VALUE = point('nodeValues[0].value', 'src-1:PT101') // 示例节点实时绑定

/**
 * 挂载宿主组件并返回实时读数控制句柄。
 * @param dashboardId 初始大屏 ID
 * @param initial 初始绑定视图列表
 */
function mountLive(dashboardId = 'd1', initial: BindingView[] = [NODE_VALUE]) {
  const bindings = ref<BindingView[]>(initial)
  const screen = ref(dashboardId)
  let latest: ReturnType<typeof useTwin2dLiveValues> | null = null
  const host = defineComponent({
    /** 初始化实时读数控制器并渲染占位节点。 */
    setup() {
      latest = useTwin2dLiveValues(
        () => screen.value,
        () => bindings.value,
      )
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return {
    wrapper,
    bindings,
    screen,
    state: () => latest?.state.value,
    tally: () => latest?.tally.value,
    read: () => latest?.readBinding(),
    sample: () => latest?.read('src-1:PT101'),
  }
}

/**
 * 构造正常状态的数值样本。
 * @param value 采样数值
 */
function sample(value: number): PointSample {
  return { state: 'ok', value, timestampMs: 7, quality: 'good' }
}

beforeEach(() => {
  connectionState.value = 'open'
  __resetProviders()
  subscribed.length = 0
  dropped.length = 0
  emit = () => undefined
})

/** 验证实时通道主题订阅、切换重订与卸载退订行为。 */
describe('订阅', () => {
  /** 验证挂载后订阅当前大屏对应的主题。 */
  it('订的是这张大屏的主题', () => {
    mountLive('d7')

    expect(subscribed).toEqual(['dashboard:d7'])
  })

  /** 验证大屏 ID 为空时不发起任何主题订阅。 */
  it('大屏 id 还没读出来时一个主题都不订', () => {
    mountLive('')

    expect(subscribed).toEqual([])
  })

  /** 验证切换大屏 ID 时退订旧主题并订阅新主题。 */
  it('换一张屏要重订，哪怕点位表一模一样', async () => {
    const live = mountLive('d1')

    live.screen.value = 'd2'
    await live.wrapper.vm.$nextTick()

    expect(subscribed).toEqual(['dashboard:d1', 'dashboard:d2'])
    expect(dropped).toEqual(['dashboard:d1'])
  })

  /** 验证组件卸载时退订当前主题。 */
  it('卸载时退订，切走的页面不再收消息', () => {
    const live = mountLive('d1')

    live.wrapper.unmount()

    expect(dropped).toEqual(['dashboard:d1'])
  })
})

/** 验证连接中断、未绑定、等待、实时与陈旧等状态分档与计数口径。 */
describe('取不到的时候要说出口', () => {
  /** 验证断线期间读取器与样本查询均拒绝返回缓存值。 */
  it('断线后助手与画中画均拒绝缓存值', () => {
    const live = mountLive()
    emit('src-1:PT101', sample(3.5))
    connectionState.value = 'closed'
    expect(live.sample()).toMatchObject({ state: 'error' })
    expect(live.read()?.(NODE_VALUE, {})).toMatchObject({ state: 'error' })
    expect(live.state()).not.toBe('live')
    connectionState.value = 'open'
    expect(live.sample()).toBeUndefined()
    expect(live.read()?.(NODE_VALUE, {})).toEqual({ state: 'pending' })
    emit('src-1:PT101', sample(4.5))
    expect(live.sample()).toMatchObject({ state: 'ok', value: 4.5 })
    live.wrapper.unmount()
  })
  /** 验证缺少大屏 ID 时状态报告为未接线。 */
  it('还不知道是哪张屏就说不知道', () => {
    const live = mountLive('')

    expect(live.state()).toBe('unwired')
  })

  /** 验证仅存在静态常量绑定时状态为空闲且计数为零。 */
  it('一条实时绑定都没有时是「没绑」，不是「没数」', () => {
    const live = mountLive('d1', [CONSTANT])

    expect(live.state()).toBe('idle')
    expect(live.tally()).toEqual({ bound: 0, received: 0 })
  })

  /** 验证存在实时绑定但未收到样本时状态为等待并统计绑定数。 */
  it('绑了却一帧都没来时是「在等」，并报出等着的是几个', () => {
    const live = mountLive('d1', [
      NODE_VALUE,
      point('nodeStatus[0].status', 'src-1:ST1'),
    ])

    expect(live.state()).toBe('waiting')
    expect(live.tally()).toEqual({ bound: 2, received: 0 })
  })

  /** 验证收到样本后状态切换为实时并更新已收到计数。 */
  it('收到一帧就转「在推」，并数得出收到几个', async () => {
    const live = mountLive('d1', [
      NODE_VALUE,
      point('nodeStatus[0].status', 'src-1:ST1'),
    ])

    emit('src-1:PT101', sample(3.5))
    await live.wrapper.vm.$nextTick()

    expect(live.state()).toBe('live')
    expect(live.tally()).toEqual({ bound: 2, received: 1 })
  })

  /** 验证陈旧样本使状态降级且仍计入已收到数量。 */
  it('陈旧快照会降低预览提示且仍算已收到读数', async () => {
    const live = mountLive('d1')

    emit('src-1:PT101', {
      state: 'stale',
      value: 3.5,
      timestampMs: 1,
      quality: 'good',
    })
    await live.wrapper.vm.$nextTick()

    expect(live.state()).toBe('degraded')
    expect(live.tally()).toEqual({ bound: 1, received: 1 })
  })

  /** 验证变更绑定后已解绑点位不再计入已收到统计。 */
  it('改绑定之后，已经不绑了的点位不再算进已收到', async () => {
    const live = mountLive('d1')

    emit('src-1:PT101', sample(3.5))
    await live.wrapper.vm.$nextTick()
    live.bindings.value = [point('nodeValues[0].value', 'src-1:PT999')]
    await live.wrapper.vm.$nextTick()

    expect(live.tally()).toEqual({ bound: 1, received: 0 })
    expect(live.state()).toBe('waiting')
  })

  /** 验证各状态文案互不重复。 */
  it('四档各说各的，没有两档撞成同一句', () => {
    const texts = Object.values(TWIN_2D_LIVE_STATE_TEXT)

    expect(new Set(texts).size).toBe(texts.length)
  })
})

/** 验证绑定读取器的求值语义与每次返回新实例的契约。 */
describe('绑定读取器', () => {
  /** 验证未收到快照时绑定读取器返回等待状态。 */
  it('还没收到快照时是「在等」，不是一个空值', () => {
    const live = mountLive('d1')

    expect(live.read()?.(NODE_VALUE, {})).toEqual({ state: 'pending' })
  })

  /** 验证收到快照后绑定读取器返回实时值与时间戳。 */
  it('收到之后照实给出值与采样时刻', async () => {
    const live = mountLive('d1')

    emit('src-1:PT101', sample(3.5))
    await live.wrapper.vm.$nextTick()

    expect(live.read()?.(NODE_VALUE, {})).toEqual({
      state: 'ok',
      value: 3.5,
      timestampMs: 7,
    })
  })

  /** 验证每次调用 readBinding 均返回独立的读取器实例。 */
  it('每调一次都给一个新的读取器', () => {
    const live = mountLive('d1')

    expect(live.read()).not.toBe(live.read())
  })

  /** 验证静态常量绑定无需等待推送即可直接求值。 */
  it('常量绑定就地算，不用等推送', () => {
    const live = mountLive('d1', [CONSTANT])

    expect(live.read()?.(CONSTANT, {})).toEqual({ state: 'ok', value: 42 })
  })
})
