/** @fileoverview 验证台账标量与公式列在大屏及孪生子编辑器装配中的取数、刷新、过期判定与错误处理。 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, ref, type Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BindingPayload, DashboardNodeView } from '@dt/contracts'
import { computeModuleValues, useRuntimeData } from '@dt/runtime'
import type { RuntimeDataSource } from '@dt/runtime'

import * as client from '@/api/client'
import { toBinding } from '@/api/dashboardWire'
import {
  installDashboardSeries,
  useDatasetSeriesEpochs,
} from '@/bootstrap/dashboard'
import { useDashboardValues } from '@/composables/useDashboardValues'
import { useTwin2dLiveValues } from '@/pages/Twin2dEditor/scripts/useTwin2dLiveValues'
import { useTwinLiveValues } from '@/pages/TwinEditor/scripts/useTwinLiveValues'
import { createDatasetSubscribe } from '@/runtime/datasetStream'
import type { TopicHandler } from '@/runtime/topicRegistry'
import { normalizeTwinConfig } from '@dt/twin-config'

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({ connectionState: { value: 'open' } }),
}))

// 示例台账公式列绑定
const DATASET_BINDING: BindingPayload = {
  id: 'b1',
  nodeId: 'n1',
  fieldKey: 'value',
  sourceKind: 'dataset',
  nodeKey: null,
  staticValueJson: null,
  computeJson: null,
  detailJson: { datasetKey: 'ds:demo_heat_recovery:烟气余热输出', range: {} },
  transformJson: null,
  createdAt: '',
  updatedAt: '',
}

/**
 * 构造当日窗口台账绑定对象。
 * @param timezone 业务时区名称
 */
function dailyBinding(timezone?: string): BindingPayload {
  return toBinding({
    id: 'daily',
    node_id: 'n1',
    field_key: 'daily',
    source_kind: 'dataset',
    node_key: null,
    static_value_json: null,
    compute_json: null,
    transform_json: null,
    created_at: '',
    updated_at: '',
    detail_json: {
      dataset_key: 'ds:demo_heat_recovery:烟气余热输出',
      range: { last_window: 'today' },
      ...(timezone === undefined ? {} : { timezone }),
    },
  })
}

// 包含台账绑定与派生槽绑定的示例大屏节点
const NODE: DashboardNodeView = {
  id: 'n1',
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
  bindings: [
    DATASET_BINDING,
    {
      ...DATASET_BINDING,
      id: 'b2',
      fieldKey: 'total',
      sourceKind: 'computed',
      detailJson: null,
      computeJson: { op: 'sum', inputs: ['value'] },
    },
  ],
}

let requestMock: ReturnType<typeof vi.fn<typeof client.requestData>>
const mounted: ReturnType<typeof mount>[] = []
let formulaValue = 5.8059097391
let latestFailure = false
let latestStatus = 503
let latestTimestamp: string | null = null

/**
 * 挂载带台账装配的大屏测试宿主。
 * @param hasDatasetAccess 是否允许访问台账数据
 * @param initialNode 初始测试节点
 */
function mountDashboard(hasDatasetAccess = true, initialNode = NODE) {
  const nodes = ref([initialNode])
  const scope = ref('d1')
  let source: RuntimeDataSource | null = null
  const child = defineComponent({
    /** 读取并渲染模块计算值。 */
    setup() {
      const runtime = useRuntimeData()
      source = runtime
      return () =>
        h(
          'span',
          JSON.stringify(
            computeModuleValues({
              specs: [],
              bindings: nodes.value[0]?.bindings ?? [],
              read: runtime.readBinding(),
            }).values,
          ),
        )
    },
  })
  const host = defineComponent({
    /** 装配大屏取数源并渲染子组件。 */
    setup() {
      const values = useDashboardValues(
        () => nodes.value,
        () => scope.value,
        { hasDatasetAccess },
      )
      installDashboardSeries({
        readPoint: values.read,
        readBinding: values.readBinding,
      })
      return () => h(child)
    },
  })
  const wrapper = mount(host)
  mounted.push(wrapper)
  return {
    wrapper,
    nodes,
    scope,
    read: (binding = DATASET_BINDING) => source?.readBinding()(binding, {}),
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
  formulaValue = 5.8059097391
  latestFailure = false
  latestStatus = 503
  latestTimestamp = null
  requestMock = vi
    .fn<typeof client.requestData>()
    .mockImplementation((path: string) => {
      if (path !== '/dataset-tables:batch-latest')
        return Promise.reject(new Error(`未预期的请求：${path}`))
      return latestFailure
        ? Promise.reject(
            new client.BizError(
              1,
              `${latestStatus} 不可用`,
              latestStatus,
              'trace',
            ),
          )
        : Promise.resolve({
            items: [
              {
                code: 'demo_heat_recovery',
                is_missing: false,
                ts:
                  latestTimestamp ??
                  new Date(Date.now() - 300000).toISOString(),
                values: {},
                computed: { 烟气余热输出: formulaValue },
                column_keys: ['烟气余热输出'],
                collect_mode: 'aggregate',
                collect_interval_ms: 300000,
                is_enabled: true,
              },
            ],
          })
    })
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  for (const wrapper of mounted.splice(0)) wrapper.unmount()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 验证大屏级台账标量与当日绑定的装配行为。 */
describe('台账标量的屏级装配', () => {
  /** 验证当日绑定跨零点清空昨日值而普通绑定保留旧值。 */
  it('当日绑定跨上海零点清空昨日累计，同列普通绑定仍保留最新值', async () => {
    vi.setSystemTime(new Date('2026-10-23T15:59:30Z'))
    latestTimestamp = '2026-10-23T15:55:00Z'
    const daily = dailyBinding('Asia/Shanghai')
    const { wrapper, read } = mountDashboard(true, {
      ...NODE,
      bindings: [DATASET_BINDING, daily],
    })
    await flushPromises()
    expect(read(daily)).toMatchObject({ value: formulaValue })
    latestFailure = true
    await vi.advanceTimersByTimeAsync(60000)
    expect(read(daily)).toMatchObject({ state: 'ok', value: null })
    expect(wrapper.text()).toContain('"daily":null')
    expect(read()).toMatchObject({ value: formulaValue, isStale: true })
    latestFailure = false
    latestTimestamp = '2026-10-23T16:00:00Z'
    formulaValue = 0
    await vi.advanceTimersByTimeAsync(60000)
    expect(read(daily)).toMatchObject({ state: 'ok', value: 0 })
  })

  /** 验证当日绑定按各自业务时区判断日期及无效时区报错。 */
  it('latest 尚是昨日时按各绑定的业务时区决定当日，无时区不读浏览器设置', async () => {
    vi.setSystemTime(new Date('2026-10-23T16:01:00Z'))
    latestTimestamp = '2026-10-23T15:55:00Z'
    const shanghai = dailyBinding()
    const utc = { ...dailyBinding('UTC'), id: 'utc', fieldKey: 'utc' }
    const invalid = {
      ...dailyBinding('Mars/Olympus'),
      id: 'invalid',
      fieldKey: 'invalid',
    }
    const { read } = mountDashboard(true, {
      ...NODE,
      bindings: [shanghai, utc, invalid],
    })
    await flushPromises()
    expect(read(shanghai)).toMatchObject({ state: 'ok', value: null })
    expect(read(utc)).toMatchObject({ state: 'ok', value: formulaValue })
    expect(read(invalid)).toEqual({
      state: 'error',
      message: '当日台账绑定的时区无效',
    })
    latestTimestamp = '2026-10-23T17:00:00Z'
    await vi.advanceTimersByTimeAsync(60000)
    expect(read(shanghai)).toMatchObject({ state: 'ok', value: null })
  })

  /** 验证台账公式列与派生槽经装配后可读取真实值。 */
  it('已保存的台账公式列经过序列装配后仍显示真实值，computed 输入也可读取', async () => {
    const { wrapper } = mountDashboard()
    await flushPromises()
    expect(wrapper.text()).toContain('"value":5.8059097391')
    expect(wrapper.text()).toContain('"total":5.8059097391')
    expect(requestMock).toHaveBeenCalledWith(
      '/dataset-tables:batch-latest',
      expect.objectContaining({
        method: 'POST',
        baseUrl: '/api/v1/platform',
        body: { codes: ['demo_heat_recovery'] },
        signal: expect.any(AbortSignal),
      }),
    )
    wrapper.unmount()
  })

  /** 验证台账按表周期刷新并在卸载后停止请求。 */
  it('一次按表请求，分钟刷新可读到新值；卸载后停止请求', async () => {
    const { wrapper } = mountDashboard()
    await flushPromises()
    expect(requestMock).toHaveBeenCalledTimes(1)
    formulaValue = 9
    await vi.advanceTimersByTimeAsync(60000)
    expect(wrapper.text()).toContain('"value":9')
    expect(requestMock).toHaveBeenCalledTimes(2)
    wrapper.unmount()
    await vi.advanceTimersByTimeAsync(120000)
    expect(requestMock).toHaveBeenCalledTimes(2)
  })

  /** 验证刷新在途时不会误将旧值标记为陈旧。 */
  it('刷新在途时不拿新时钟判旧值过期，慢响应期间不闪陈旧角标', async () => {
    latestTimestamp = new Date(Date.now() - 601000).toISOString()
    const { read } = mountDashboard()
    await flushPromises()
    expect(read()).not.toHaveProperty('isStale')
    let release: (() => void) | undefined
    requestMock.mockImplementationOnce(
      (path: string) =>
        new Promise((resolve) => {
          release = () => {
            resolve({
              items: [
                {
                  code: 'demo_heat_recovery',
                  is_missing: false,
                  ts: new Date().toISOString(),
                  values: {},
                  computed: { 烟气余热输出: formulaValue },
                  column_keys: ['烟气余热输出'],
                  collect_mode: 'aggregate',
                  collect_interval_ms: 300000,
                  is_enabled: true,
                },
              ],
            })
          }
          expect(path).toBe('/dataset-tables:batch-latest')
        }),
    )
    await vi.advanceTimersByTimeAsync(60000)
    expect(read()).not.toHaveProperty('isStale')
    release?.()
    await flushPromises()
    expect(read()).toMatchObject({ state: 'ok', value: formulaValue })
    expect(read()).not.toHaveProperty('isStale')
  })

  /** 验证刷新失败保留陈旧值且恢复成功后清除陈旧标记。 */
  it('刷新失败保留最后值并标陈旧，恢复成功才撤掉标记', async () => {
    const { read } = mountDashboard()
    await flushPromises()
    latestFailure = true
    await vi.advanceTimersByTimeAsync(60000)
    expect(read()).toMatchObject({
      state: 'ok',
      value: 5.8059097391,
      isStale: true,
    })
    latestFailure = false
    await vi.advanceTimersByTimeAsync(60000)
    expect(read()).toMatchObject({
      state: 'ok',
      value: 5.8059097391,
      dependsOnRealtime: false,
    })
    expect(read()).not.toHaveProperty('isStale')
  })

  /** 验证数据时间长期不推进时会标记为陈旧。 */
  it('latest 请求成功但桶时间一直不前进时，超过应到的下一桶后标陈旧', async () => {
    latestTimestamp = new Date(Date.now() - 300000).toISOString()
    const { read } = mountDashboard()
    await flushPromises()
    expect(read()).not.toHaveProperty('isStale')
    await vi.advanceTimersByTimeAsync(420000)
    expect(read()).toMatchObject({
      state: 'ok',
      value: 5.8059097391,
      isStale: true,
    })
  })

  /** 验证首轮取数失败返回明确错误信息。 */
  it('首轮失败显示具体原因，不拿零值冒充台账读数', async () => {
    latestFailure = true
    const { read } = mountDashboard()
    await flushPromises()
    expect(read()).toEqual({
      state: 'error',
      message: '台账最新值取数失败：503 不可用',
    })
  })

  /** 验证鉴权或资源缺失错误会清除旧值并返回错误状态。 */
  it.each([401, 403, 404])(
    '刷新得到 %s 后清除旧值，不以陈旧缓存继续展示',
    async (status) => {
      const { read } = mountDashboard()
      await flushPromises()
      latestFailure = true
      latestStatus = status
      await vi.advanceTimersByTimeAsync(60000)
      expect(read()).toEqual({
        state: 'error',
        message: `台账最新值取数失败：${status} 不可用`,
      })
    },
  )

  /** 验证无台账权限的公开屏返回提示且不发起请求。 */
  it('匿名公开屏明确提示且不调用台账 API', async () => {
    const { read } = mountDashboard(false)
    await flushPromises()
    expect(read()).toEqual({
      state: 'error',
      message: '公开大屏不提供台账数据，请登录后查看',
    })
    await vi.advanceTimersByTimeAsync(60000)
    expect(requestMock).not.toHaveBeenCalled()
  })

  /** 验证页面隐藏暂停刷新并在恢复前台时立即拉取。 */
  it('隐藏时暂停，回到前台立即重新读取', async () => {
    mountDashboard()
    await flushPromises()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    await vi.advanceTimersByTimeAsync(120000)
    expect(requestMock).toHaveBeenCalledTimes(1)
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    document.dispatchEvent(new Event('visibilitychange'))
    await flushPromises()
    expect(requestMock).toHaveBeenCalledTimes(2)
  })

  /** 验证切换大屏会中止在途请求并忽略过期响应。 */
  it('切屏作废在途请求，旧屏晚返回也不能覆盖新屏读数', async () => {
    let resolveOld: ((value: unknown) => void) | undefined
    requestMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        }),
    )
    const { wrapper, scope } = mountDashboard()
    scope.value = 'd2'
    formulaValue = 8
    await flushPromises()
    expect(wrapper.text()).toContain('"value":8')
    resolveOld?.({ items: [] })
    await flushPromises()
    expect(wrapper.text()).toContain('"value":8')
    const oldOptions: unknown = requestMock.mock.calls[0]?.[1]
    expect(oldOptions).toMatchObject({ signal: { aborted: true } })
  })
})

/** 验证孪生子编辑器的台账数据装配。 */
describe('孪生子编辑器的台账装配', () => {
  /** 验证 2D 子编辑器读取台账列并在卸载时中止请求。 */
  it('2D 子编辑器读取同一真实列，卸载时终止读取', async () => {
    let live: ReturnType<typeof useTwin2dLiveValues> | null = null
    const wrapper = mount(
      defineComponent({
        /** 初始化 2D 子编辑器实时值状态。 */
        setup() {
          live = useTwin2dLiveValues(
            () => 'd1',
            () => [DATASET_BINDING],
          )
          return () => h('div')
        },
      }),
    )
    mounted.push(wrapper)
    await flushPromises()
    /** 读取当前示例台账绑定值。 */
    const read = () => live?.readBinding()(DATASET_BINDING, {})
    expect(read()).toMatchObject({
      state: 'ok',
      value: 5.8059097391,
      dependsOnRealtime: false,
    })
    wrapper.unmount()
    const options: unknown = requestMock.mock.calls[0]?.[1]
    expect(options).toMatchObject({ signal: { aborted: true } })
    await vi.advanceTimersByTimeAsync(120000)
    expect(requestMock).toHaveBeenCalledTimes(1)
  })

  /** 验证 3D 子编辑器绑定数据过期后移除旧值并报错。 */
  it('3D 子编辑器绑定公式列，数据过期后移除旧值并明确报错', async () => {
    let live: ReturnType<typeof useTwinLiveValues> | null = null
    const bound = { ...DATASET_BINDING, fieldKey: 'panelValues[0].value' }
    const config = normalizeTwinConfig({
      panels: [{ id: 'p1', fields: [{ key: 'heat', label: '余热' }] }],
    })
    const wrapper = mount(
      defineComponent({
        /** 初始化 3D 子编辑器实时值状态。 */
        setup() {
          live = useTwinLiveValues(
            () => 'd1',
            () => config,
            () => [bound],
          )
          return () => h('div')
        },
      }),
    )
    mounted.push(wrapper)
    await flushPromises()
    /** 获取当前场景值快照。 */
    const values = () => live?.scene.value
    /** 读取目标台账绑定值。 */
    const read = () => live?.readBinding()(bound, {})
    expect(values()?.panels).toEqual({ 'p1::heat': { value: 5.8059097391 } })
    latestFailure = true
    await vi.advanceTimersByTimeAsync(60000)
    expect(values()?.panels).toEqual({})
    expect(read()).toEqual({
      state: 'error',
      message: '台账数据已过期，请检查台账采集与重算',
    })
  })
})

/** 验证台账标量 WS 实时推送、自适应退避、竞态保护与按表序列失效。 */
describe('台账实时推送与按表失效', () => {
  /** 验证 WS 推送实时更新读数并将 HTTP 轮询退避至 5 分钟兜底，断线后自动切回分钟轮询。 */
  it('WS 推送实时更新标量并退避 HTTP 轮询，断线切回分钟兜底且保留过期时钟判定', async () => {
    const connectionState = ref<'open' | 'closed'>('open')
    const handlers = new Map<string, Set<TopicHandler>>()
    const channel = {
      connectionState,
      subscribe(topic: string, handler: TopicHandler) {
        const set = handlers.get(topic) ?? new Set<TopicHandler>()
        set.add(handler)
        handlers.set(topic, set)
        return () => {
          set.delete(handler)
        }
      },
    }
    const emit = (payload: Record<string, unknown>) => {
      for (const handler of handlers.get('dashboard:d1') ?? []) handler(payload)
    }
    const state: {
      live: Readonly<Ref<boolean>> | null
      source: RuntimeDataSource | null
    } = { live: null, source: null }
    const host = defineComponent({
      /** 装配带台账实时推送的大屏测试宿主。 */
      setup() {
        const values = useDashboardValues(
          () => [NODE],
          () => 'd1',
          {
            subscribeDataset: createDatasetSubscribe(
              channel,
              () => 'dashboard:d1',
            ),
            connectionState: () => connectionState.value,
          },
        )
        state.live = values.hasDatasetLivePush
        installDashboardSeries({
          readPoint: values.read,
          readBinding: values.readBinding,
        })
        return () =>
          h(
            defineComponent({
              /** 读取运行时数据源。 */
              setup() {
                state.source = useRuntimeData()
                return () => h('span')
              },
            }),
          )
      },
    })
    const wrapper = mount(host)
    mounted.push(wrapper)
    await flushPromises()
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(state.live?.value).toBe(false)

    const pushTs = Date.now()
    emit({
      items: [
        {
          kind: 'dataset',
          datasetKey: 'ds:demo_heat_recovery:烟气余热输出',
          tableCode: 'demo_heat_recovery',
          state: 'ok',
          value: 77.7,
          timestampMs: pushTs,
          staleAtMs: pushTs + 120_000,
        },
      ],
    })
    expect(state.live?.value).toBe(true)
    expect(state.source?.readBinding()(DATASET_BINDING, {})).toMatchObject({
      state: 'ok',
      value: 77.7,
    })

    await vi.advanceTimersByTimeAsync(180_000)
    expect(requestMock).toHaveBeenCalledTimes(1)
    expect(state.source?.readBinding()(DATASET_BINDING, {})).toMatchObject({
      state: 'ok',
      value: 77.7,
      isStale: true,
    })

    await vi.advanceTimersByTimeAsync(120_000)
    expect(requestMock).toHaveBeenCalledTimes(2)

    connectionState.value = 'closed'
    await flushPromises()
    expect(state.live?.value).toBe(false)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(requestMock).toHaveBeenCalledTimes(3)
  })

  /** 验证在途慢 HTTP 响应不会覆盖已先到达的新 WS 推送读数。 */
  it('WS 推送早于慢 HTTP 响应到达时不被旧值倒退覆盖', async () => {
    let resolveSlow: ((value: unknown) => void) | undefined
    requestMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSlow = resolve
        }),
    )
    const handlers = new Map<string, Set<TopicHandler>>()
    const channel = {
      connectionState: ref<'open'>('open'),
      subscribe(topic: string, handler: TopicHandler) {
        const set = handlers.get(topic) ?? new Set<TopicHandler>()
        set.add(handler)
        handlers.set(topic, set)
        return () => set.delete(handler)
      },
    }
    const state: { source: RuntimeDataSource | null } = { source: null }
    const wrapper = mount(
      defineComponent({
        /** 挂载带慢初读的推送测试宿主。 */
        setup() {
          const values = useDashboardValues(
            () => [NODE],
            () => 'd1',
            {
              subscribeDataset: createDatasetSubscribe(
                channel,
                () => 'dashboard:d1',
              ),
              connectionState: () => 'open',
            },
          )
          installDashboardSeries({
            readPoint: values.read,
            readBinding: values.readBinding,
          })
          return () =>
            h(
              defineComponent({
                /** 读取运行时绑定值。 */
                setup() {
                  state.source = useRuntimeData()
                  return () => h('span')
                },
              }),
            )
        },
      }),
    )
    mounted.push(wrapper)
    const now = Date.now()
    for (const handler of handlers.get('dashboard:d1') ?? []) {
      handler({
        items: [
          {
            kind: 'dataset',
            datasetKey: 'ds:demo_heat_recovery:烟气余热输出',
            tableCode: 'demo_heat_recovery',
            state: 'ok',
            value: 99.9,
            timestampMs: now,
            staleAtMs: null,
          },
        ],
      })
    }
    resolveSlow?.({
      items: [
        {
          code: 'demo_heat_recovery',
          is_missing: false,
          ts: new Date(now - 60_000).toISOString(),
          values: {},
          computed: { 烟气余热输出: 1.1 },
          column_keys: ['烟气余热输出'],
          collect_mode: 'aggregate',
          collect_interval_ms: 300000,
          is_enabled: true,
        },
      ],
    })
    await flushPromises()
    expect(state.source?.readBinding()(DATASET_BINDING, {})).toMatchObject({
      state: 'ok',
      value: 99.9,
    })
  })

  /** 验证按表变更节拍仅推进变更表并按 WS 状态调整兜底周期。 */
  it('useDatasetSeriesEpochs 收到 dataset_changed 仅推进对应表节拍，且在线退避至 5 分钟', async () => {
    const connectionState = ref<'open' | 'closed'>('open')
    const handlers = new Map<string, Set<TopicHandler>>()
    const channel = {
      connectionState,
      subscribe(topic: string, handler: TopicHandler) {
        const set = handlers.get(topic) ?? new Set<TopicHandler>()
        set.add(handler)
        handlers.set(topic, set)
        return () => set.delete(handler)
      },
    }
    const readerBox: { read: ((code: string) => number) | null } = {
      read: null,
    }
    const wrapper = mount(
      defineComponent({
        /** 初始化按表台账节拍读取器。 */
        setup() {
          readerBox.read = useDatasetSeriesEpochs(channel, () => 'dashboard:d1')
          return () => h('div')
        },
      }),
    )
    mounted.push(wrapper)
    expect(readerBox.read?.('energy')).toBe(0)
    expect(readerBox.read?.('water')).toBe(0)

    for (const handler of handlers.get('dashboard:d1') ?? []) {
      handler({
        items: [{ kind: 'dataset_changed', tableCode: 'energy', ts: null }],
      })
    }
    expect(readerBox.read?.('energy')).toBe(1)
    expect(readerBox.read?.('water')).toBe(0)

    await vi.advanceTimersByTimeAsync(60_000)
    expect(readerBox.read?.('water')).toBe(0)
    await vi.advanceTimersByTimeAsync(240_000)
    expect(readerBox.read?.('water')).toBe(1)

    connectionState.value = 'closed'
    await flushPromises()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(readerBox.read?.('water')).toBe(2)
  })
})
