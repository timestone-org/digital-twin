/** @fileoverview 验证大屏实时值订阅的变更重订、换屏清缓存、取数源读取与连接态切换行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type {
  BindingPayload,
  DashboardNodePayload,
  ModuleConnectionState,
  PointValueListener,
} from '@dt/contracts'
import { useRuntimeData } from '@dt/runtime'
import type { SubscribePoints } from '@/runtime/pointStream'
import type { RuntimeDataSource } from '@dt/runtime'

import {
  useDashboardValues,
  type DashboardValues,
} from '@/composables/useDashboardValues'

const unsubscribe = vi.fn()
let asked: string[][] = []
/** 占位点位值监听回调。 */
let emit: PointValueListener = () => undefined

let subscribe: SubscribePoints | undefined

/** 安装记录订阅调用的假实时通道。 */
function connectFakeRealtime(): void {
  subscribe = (nodeKeys, onValue) => {
    asked.push([...nodeKeys])
    emit = onValue
    return unsubscribe
  }
}

/**
 * 构造测试点位绑定。
 * @param nodeKey 点位键名
 */
function binding(nodeKey: string | null): BindingPayload {
  return {
    id: `b-${nodeKey ?? 'none'}`,
    nodeId: 'n1',
    fieldKey: `value-${nodeKey ?? 'none'}`,
    sourceKind: 'opcua',
    nodeKey,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
  }
}

/**
 * 构造带指定绑定列表的测试节点。
 * @param bindings 节点绑定列表
 */
function node(bindings: BindingPayload[]): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings,
  }
}

/**
 * 挂载实时值测试宿主并暴露提供的取数源。
 * @param initial 初始节点列表
 * @param initialScope 初始大屏标识
 * @param connectionState 运行态连接状态读取器
 * @param currentConnection 当前通道连接状态读取器
 */
function mountValues(
  initial: DashboardNodePayload[],
  initialScope = 'd1',
  connectionState?: () => ModuleConnectionState,
  currentConnection?: () => ModuleConnectionState,
) {
  const nodes = ref<DashboardNodePayload[]>(initial)
  const scope = ref(initialScope)
  let source: RuntimeDataSource | null = null
  let values: DashboardValues | null = null
  const child = {
    /** 注入并记录父组件提供的取数源。 */
    setup() {
      source = useRuntimeData()
      return () => h('span')
    },
  }
  const host = defineComponent({
    /** 初始化实时值状态并渲染子组件。 */
    setup() {
      const found = useDashboardValues(
        () => nodes.value,
        () => scope.value,
        { subscribe, connectionState, currentConnection },
      )
      values = found
      return () => h('div', [String(found.sampleCount.value), h(child)])
    },
  })
  const wrapper = mount(host)
  return { wrapper, nodes, scope, read: () => source, values: () => values }
}

beforeEach(() => {
  subscribe = undefined
  asked = []
  unsubscribe.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证实时点位订阅与退订生命周期。 */
describe('订阅', () => {
  /** 验证仅订阅有效点位且去重升序排列。 */
  it('只订实时且已挑点的那些点位，去重后升序', () => {
    connectFakeRealtime()
    mountValues([node([binding('s:b'), binding('s:a'), binding(null)])])

    expect(asked).toEqual([['s:a', 's:b']])
  })

  /** 验证无点位时不发起订阅。 */
  it('一个点位都没有时不去订', () => {
    connectFakeRealtime()
    mountValues([node([])])

    expect(asked).toEqual([])
  })

  /** 验证缺失订阅实现时仍可装配读取器。 */
  it('没有订阅入口时仍可装好读取器', () => {
    const { wrapper } = mountValues([node([binding('s:a')])])

    expect(asked).toEqual([])
    wrapper.unmount()
  })

  /** 验证绑定变化时先退旧订阅再建新订阅。 */
  it('绑定变了先退旧订阅再订新的', async () => {
    connectFakeRealtime()
    const { wrapper, nodes } = mountValues([node([binding('s:a')])])

    nodes.value = [node([binding('s:a'), binding('s:b')])]
    await wrapper.vm.$nextTick()

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(asked).toEqual([['s:a'], ['s:a', 's:b']])
  })

  /** 验证切换大屏即使点位相同也会重新订阅。 */
  it('换了一张屏，点位表一模一样也要先退旧订阅再订新的', async () => {
    connectFakeRealtime()
    const { wrapper, scope } = mountValues([node([binding('s:a')])])

    scope.value = 'd2'
    await wrapper.vm.$nextTick()

    expect(unsubscribe).toHaveBeenCalledTimes(1)
    expect(asked).toEqual([['s:a'], ['s:a']])
  })

  /** 验证组件卸载时取消订阅。 */
  it('卸载时退订', () => {
    connectFakeRealtime()
    const { wrapper } = mountValues([node([binding('s:a')])])

    wrapper.unmount()

    expect(unsubscribe).toHaveBeenCalledTimes(1)
  })
})

/** 验证换屏与改绑定时的快照缓存处理。 */
describe('换屏时的快照缓存', () => {
  /** 验证切换大屏时清空旧屏快照缓存。 */
  it('换屏把上一屏的快照清掉，读回「等首帧」而不是上一屏的旧值', async () => {
    connectFakeRealtime()
    const { wrapper, scope, read } = mountValues([node([binding('s:a')])])
    emit('s:a', { state: 'ok', value: 21, timestampMs: 99, quality: 'good' })

    scope.value = 'd2'
    await wrapper.vm.$nextTick()

    expect(read()?.readBinding()(binding('s:a'), {})).toEqual({
      state: 'pending',
    })
    expect(wrapper.text()).toContain('0')
  })

  /** 验证仅变更绑定时保留已有快照缓存。 */
  it('只是绑定变了不清快照——编辑器里改一次绑定就闪一次整屏的值', async () => {
    connectFakeRealtime()
    const { wrapper, nodes, read } = mountValues([node([binding('s:a')])])
    emit('s:a', { state: 'ok', value: 21, timestampMs: 99, quality: 'good' })

    nodes.value = [node([binding('s:a'), binding('s:b')])]
    await wrapper.vm.$nextTick()

    expect(read()?.readBinding()(binding('s:a'), {})).toEqual({
      state: 'ok',
      value: 21,
      timestampMs: 99,
    })
  })
})

/** 验证取数源读取与更新计数。 */
describe('取数源', () => {
  /** 验证取数源将快照转换为槽结果。 */
  it('装上的读取器把快照读成槽结果', () => {
    connectFakeRealtime()
    const { read } = mountValues([node([binding('s:a')])])

    emit('s:a', {
      state: 'ok',
      value: 21,
      timestampMs: 99,
      quality: 'good',
    })

    expect(read()?.readBinding()(binding('s:a'), {})).toEqual({
      state: 'ok',
      value: 21,
      timestampMs: 99,
    })
  })

  /** 验证未收到快照的点位返回等待状态。 */
  it('还没收到过快照的点位是等首帧', () => {
    connectFakeRealtime()
    const { read } = mountValues([node([binding('s:a')])])

    expect(read()?.readBinding()(binding('s:a'), {})).toEqual({
      state: 'pending',
    })
  })

  /** 验证接收快照时会更新采样计数。 */
  it('收到的快照数会记进计数，界面据它显示「有几个点位在更新」', async () => {
    connectFakeRealtime()
    const { wrapper } = mountValues([node([binding('s:a')])])

    emit('s:a', { state: 'error', errorMessage: '读不到' })
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('1')
  })
})

/** 验证对外暴露的快照缓存一致性。 */
describe('透出去的那份快照缓存', () => {
  /** 验证外部读取与画布渲染共享同一快照缓存。 */
  it('与画布渲染读的是同一份缓存', () => {
    connectFakeRealtime()
    const { values, read } = mountValues([node([binding('s:a')])])

    emit('s:a', { state: 'ok', value: 21, timestampMs: 99, quality: 'good' })

    expect(values()?.read('s:a')).toEqual({
      state: 'ok',
      value: 21,
      timestampMs: 99,
      quality: 'good',
    })
    expect(read()?.readBinding()(binding('s:a'), {})).toMatchObject({
      value: 21,
    })
  })

  /** 验证缺失快照的点位返回 undefined。 */
  it('没收到过的点位给 undefined，不拿一个空值冒充首帧', () => {
    connectFakeRealtime()
    const { values } = mountValues([node([binding('s:a')])])

    expect(values()?.read('s:a')).toBeUndefined()
  })
})

/** 验证连接态感知与重连后缓存行为。 */
describe('连接态', () => {
  /** 验证编辑器重连后逐点等待首帧刷新。 */
  it('编辑器重连后逐点等待首帧，断线旧值不能再次验收', () => {
    connectFakeRealtime()
    const state = ref<ModuleConnectionState>('open')
    const found = mountValues(
      [node([binding('s:a'), binding('s:b')])],
      'd1',
      undefined,
      () => state.value,
    )
    emit('s:a', { state: 'ok', value: 42, timestampMs: 99, quality: 'good' })
    emit('s:b', { state: 'ok', value: 8, timestampMs: 99, quality: 'good' })
    state.value = 'reconnecting'
    emit('s:a', { state: 'ok', value: 43, timestampMs: 100, quality: 'good' })
    state.value = 'open'
    expect(found.values()?.sampleCount.value).toBe(0)
    expect(found.values()?.read('s:a')).toBeUndefined()
    expect(found.read()?.readBinding()(binding('s:a'), {})).toEqual({
      state: 'pending',
    })
    emit('s:a', { state: 'ok', value: 44, timestampMs: 101, quality: 'good' })
    expect(found.values()?.read('s:a')).toMatchObject({ value: 44 })
    expect(found.values()?.read('s:b')).toBeUndefined()
    found.wrapper.unmount()
  })

  /** 验证运行页断线时保留最后值并暴露连接态。 */
  it('运行页仍保留最后值，并提供断线状态用于陈旧标识', () => {
    connectFakeRealtime()
    const state = ref<ModuleConnectionState>('open')
    const found = mountValues([node([binding('s:a')])], 'd1', () => state.value)
    emit('s:a', { state: 'ok', value: 42, timestampMs: 99, quality: 'good' })
    state.value = 'reconnecting'
    expect(found.read()?.readBinding()(binding('s:a'), {})).toMatchObject({
      value: 42,
    })
    expect(found.read()?.connectionState?.()).toBe('reconnecting')
    found.wrapper.unmount()
  })
  /** 验证提供的连接态读取器可实时反映最新状态。 */
  it('给了就装进取数源，且每次都现取——通道断了模块才重算得出来', () => {
    connectFakeRealtime()
    const state = ref<ModuleConnectionState>('open')
    const mounted = mountValues([node([])], 'd1', () => state.value)

    expect(mounted.read()?.connectionState?.()).toBe('open')
    state.value = 'reconnecting'
    expect(mounted.read()?.connectionState?.()).toBe('reconnecting')
  })

  /** 验证未提供连接态读取器时取数源不包含该属性。 */
  it('⚠ 不给就整支缺席：设计态的画布不该冒出「数据可能过期」', () => {
    connectFakeRealtime()
    const mounted = mountValues([node([])])

    expect(mounted.read()?.connectionState).toBeUndefined()
  })
})
