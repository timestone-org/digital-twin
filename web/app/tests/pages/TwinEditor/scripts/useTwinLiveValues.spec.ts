/** @fileoverview 孪生编辑器实时读数订阅、断线处理与场景值映射行为的测试。 */
import type { PointValueListener } from '@dt/contracts'
import { __resetProviders } from '@dt/datasources'
import { normalizeTwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { useTwinLiveValues } from '@/pages/TwinEditor/scripts/useTwinLiveValues'

const subscribed: string[] = []
/** 触发模拟点位值推送回调。 */
let emit: PointValueListener = () => undefined
const connectionState = ref('open')

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({
    connectionState,
    subscribe: (topic: string) => {
      subscribed.push(topic)
      return () => undefined
    },
  }),
}))

vi.mock('@/runtime/pointStream', () => ({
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

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1' }],
  panels: [
    {
      id: 'p1',
      fields: [
        { key: 'temp', label: '温度' },
        { key: 'flow', label: '流量' },
      ],
    },
  ],
})

/**
 * 构造测试用点位绑定记录。
 * @param fieldKey 绑定字段键
 * @param nodeKey 点位键
 */
function binding(fieldKey: string, nodeKey: string) {
  return {
    id: fieldKey,
    nodeId: 'n1',
    fieldKey,
    sourceKind: 'opcua' as const,
    nodeKey,
    staticValueJson: null,
    computeJson: null,
    transformJson: null,
    detailJson: null,
    createdAt: '',
    updatedAt: '',
  }
}

/**
 * 挂载使用实时读数组合式函数的测试宿主组件。
 * @param dashboardId 大屏标识
 */
function mountLive(dashboardId = 'd1') {
  const bindings = ref([
    binding('panelValues[1].value', 'ns=2;s=F'),
    binding('anchorValues[0].value', 'ns=2;s=A'),
  ])
  let latest: ReturnType<typeof useTwinLiveValues> | null = null
  const host = defineComponent({
    /** 初始化测试宿主组件。 */
    setup() {
      latest = useTwinLiveValues(
        () => dashboardId,
        () => CONFIG,
        () => bindings.value,
      )
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { wrapper, live: () => latest, values: () => latest?.scene.value }
}

beforeEach(() => {
  connectionState.value = 'open'
  __resetProviders()
  subscribed.length = 0
})

/** 测试实时主题订阅行为。 */
describe('订阅', () => {
  /** 验证按当前大屏标识订阅对应实时主题。 */
  it('订的是这张大屏的主题', () => {
    mountLive('d1')

    expect(subscribed).toEqual(['dashboard:d1'])
  })

  /** 验证大屏标识为空时不订阅任何主题。 */
  it('大屏 id 还没读出来时一个主题都不订', () => {
    mountLive('')

    expect(subscribed).toEqual([])
  })
})

/** 测试实时读数向场景模型的映射行为。 */
describe('缝回场景', () => {
  /** 验证断线后拒绝将旧缓存作为有效值返回。 */
  it('断线后助手与视口都拒绝把缓存当作当前有效值', () => {
    const { wrapper, live } = mountLive()
    emit('ns=2;s=F', {
      state: 'ok',
      value: 3.5,
      timestampMs: 1,
      quality: 'good',
    })
    connectionState.value = 'closed'
    expect(live()?.read('ns=2;s=F')).toEqual({
      state: 'error',
      errorMessage: '实时连接已断开，数据可能过期',
    })
    expect(
      live()?.readBinding()(binding('panelValues[1].value', 'ns=2;s=F'), {}),
    ).toEqual({
      state: 'error',
      message: '实时连接已断开，数据可能过期',
    })
    connectionState.value = 'open'
    expect(live()?.read('ns=2;s=F')).toBeUndefined()
    emit('ns=2;s=F', {
      state: 'ok',
      value: 3.5,
      timestampMs: 2,
      quality: 'good',
    })
    expect(live()?.read('ns=2;s=F')).toMatchObject({ state: 'ok', value: 3.5 })
    wrapper.unmount()
  })
  /** 验证信息牌绑定按顺序映射到对应字段读数。 */
  it('第 2 行落在扁平化后的第 2 个信息牌字段上', async () => {
    const { wrapper, values } = mountLive()

    emit('ns=2;s=F', {
      state: 'ok',
      value: 3.5,
      timestampMs: 1,
      quality: 'good',
    })
    await wrapper.vm.$nextTick()

    expect(values()?.panels).toEqual({ 'p1::flow': { value: 3.5 } })
  })

  /** 验证锚点绑定与信息牌绑定各自独立映射。 */
  it('锚点那一路各走各的，不与信息牌抢行号', async () => {
    const { wrapper, values } = mountLive()

    emit('ns=2;s=A', { state: 'ok', value: 7, timestampMs: 1, quality: 'good' })
    await wrapper.vm.$nextTick()

    expect(values()?.anchors).toEqual({ a1: { value: 7 } })
  })

  /** 验证收到过期状态时移除对应实时读数。 */
  it('视口无法标注单个旧值时，移除该实时信息牌的读数', async () => {
    const { wrapper, values } = mountLive()

    emit('ns=2;s=F', {
      state: 'ok',
      value: 3.5,
      timestampMs: 1,
      quality: 'good',
    })
    await wrapper.vm.$nextTick()
    expect(values()?.panels).toEqual({ 'p1::flow': { value: 3.5 } })

    emit('ns=2;s=F', {
      state: 'stale',
      value: 3.5,
      timestampMs: 1,
      quality: 'good',
    })
    await wrapper.vm.$nextTick()
    expect(values()?.panels).toEqual({})
  })

  /** 验证未收到推送帧时各路读数保持为空表。 */
  it('一帧都没收到时五路都是空表', () => {
    const { values } = mountLive()

    expect(values()?.panels).toEqual({})
    expect(values()?.anchors).toEqual({})
  })
})
