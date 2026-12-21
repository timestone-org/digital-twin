/** @fileoverview 大屏子系统启动装配，负责注册内置模块、配置素材地址解析、装配数据源与序列刷新节拍。 */
import type { BindingValueReader, RuntimeDataSource } from '@dt/runtime'
import type {
  HistoryQuery,
  HistoryResult,
  ModuleConnectionState,
} from '@dt/contracts'
import {
  createComputedProvider,
  createDatasetProvider,
  createHistoryProvider,
  createRealtimeProvider,
  createStaticProvider,
  registerProvider,
} from '@dt/datasources'
import {
  configureAssetImages,
  configureReportHost,
  registerBuiltinModules,
} from '@dt/modules'
import { provideRuntimeData } from '@dt/runtime'
import { configureTwin2dAssets } from '@dt/twin2d'
import { assetUrl } from '@dt/contracts'
import {
  defineAsyncComponent,
  h,
  onScopeDispose,
  ref,
  shallowRef,
  watch,
  type Ref,
  type ShallowRef,
} from 'vue'

import { ASSET_BASE_URL } from '@/config/app'
import { installTwinModelHost } from './twinModelHost'

import { installConfigControls } from '@/features/dashboard/configControls'
import {
  createBindingReader,
  type ReadPointSample,
} from '@/runtime/bindingReader'
import {
  createDatasetChangeSubscribe,
  type DatasetChannel,
} from '@/runtime/datasetStream'
import type { SubscribePoints } from '@/runtime/pointStream'
import { readDashboardSeries } from '@/runtime/seriesReader'

/** 应用壳注入大屏子系统的数据源通信端口。 */
export interface DashboardRuntimePorts {
  subscribe?: SubscribePoints // 可选的点位实时推送订阅函数
  fetchHistory?: (query: HistoryQuery) => Promise<HistoryResult> // 可选的历史序列读取函数
  fetchDatasetSeries?: (query: HistoryQuery) => Promise<HistoryResult> // 可选的台账序列读取函数
}

let modulesInstalled = false

/** 注册内置大屏模块、配置控件、素材解析器及报告宿主，重复调用仅生效一次。 */
export function installDashboardModules(): void {
  if (modulesInstalled) return
  modulesInstalled = true
  registerBuiltinModules()
  installConfigControls()
  installTwinModelHost()
  installAssetImages()
  configureReportHost(
    defineAsyncComponent({
      loader: () => import('@/features/reports/DashboardReportHost.vue'),
      timeout: 15_000,
      errorComponent: {
        render: () =>
          h(
            'div',
            { class: 'p-4 text-center text-sm text-text-secondary' },
            '报告展示组件加载失败，请刷新页面重试',
          ),
      },
    }),
  )
  installTwin2dAssets()
}

/** 配置大屏图片素材引用的地址解析函数。 */
function installAssetImages(): void {
  configureAssetImages((ref, kind) => assetUrl(ASSET_BASE_URL, kind, ref))
}

/** 配置二维孪生图标与底图素材引用的地址解析函数。 */
function installTwin2dAssets(): void {
  configureTwin2dAssets({
    resolveIcon: (ref) => assetUrl(ASSET_BASE_URL, 'icon', ref),
    resolveImage: (ref) => assetUrl(ASSET_BASE_URL, 'image', ref),
  })
}

/**
 * 注册大屏运行时所需的各类数据源提供方，每次打开新大屏时需重新装配。
 * @param ports 应用壳注入的订阅、历史与台账读取函数
 */
export function installDashboardDataSources(
  ports: DashboardRuntimePorts,
): void {
  const { subscribe } = ports
  if (subscribe !== undefined) {
    registerProvider(createRealtimeProvider({ subscribe }))
  }
  registerProvider(createStaticProvider())
  registerProvider(createComputedProvider())
  if (ports.fetchHistory !== undefined) {
    registerProvider(
      createHistoryProvider({ fetchHistory: ports.fetchHistory }),
    )
  }
  if (ports.fetchDatasetSeries !== undefined) {
    registerProvider(
      createDatasetProvider({ fetchSeries: ports.fetchDatasetSeries }),
    )
  }
}

const SERIES_REFRESH_MS = 60_000 // 大屏序列定时刷新周期（毫秒）
const SAFETY_NET_DATASET_SERIES_MS = 300_000 // WS 活跃时台账序列兜底刷新周期（毫秒）

/** 台账序列变更节拍订阅所需的最小通道接口。 */
export interface DatasetEpochChannel extends DatasetChannel {
  connectionState?: Readonly<Ref<ModuleConnectionState>> | undefined
}

/** 创建随页面可见性启停的共享序列刷新节拍读取器。 */
export function useSeriesEpoch(): () => number {
  const epoch = ref(0)
  let timer: ReturnType<typeof setInterval> | null = null

  /** 停止当前刷新定时器。 */
  function stop(): void {
    if (timer === null) return
    clearInterval(timer)
    timer = null
  }

  /** 启动周期性刷新定时器。 */
  function start(): void {
    if (timer !== null) return
    timer = setInterval(() => {
      epoch.value += 1
    }, SERIES_REFRESH_MS)
  }

  /** 根据页面可见性状态启停刷新并在恢复可见时立即触发一拍。 */
  function follow(): void {
    if (document.hidden) {
      stop()
      return
    }
    epoch.value += 1
    start()
  }

  if (!document.hidden) start()
  document.addEventListener('visibilitychange', follow)
  onScopeDispose(() => {
    stop()
    document.removeEventListener('visibilitychange', follow)
  })
  return () => epoch.value
}

/**
 * 创建按台账编码分表的变更节拍读取器，收到 WS 变更事件时仅推进对应台账节拍。
 * @param channel 实时通道接口
 * @param topicOf 返回当前大屏订阅主题的函数
 */
export function useDatasetSeriesEpochs(
  channel: DatasetEpochChannel,
  topicOf: () => string | null,
): (tableCode: string) => number {
  const slots = new Map<string, ShallowRef<number>>()
  const isVisible = ref(!document.hidden)
  let timer: ReturnType<typeof setInterval> | null = null
  let unsubscribe: (() => void) | null = null

  /**
   * 获取或初始化指定台账的响应式节拍引用。
   * @param tableCode 台账编码
   */
  function slotOf(tableCode: string): ShallowRef<number> {
    let slot = slots.get(tableCode)
    if (slot === undefined) {
      slot = shallowRef(0)
      slots.set(tableCode, slot)
    }
    return slot
  }

  /** 推进全部已跟踪台账的节拍序号。 */
  function bumpAll(): void {
    for (const slot of slots.values()) slot.value += 1
  }

  /** 停止当前兜底定时器。 */
  function stopTimer(): void {
    if (timer !== null) clearInterval(timer)
    timer = null
  }

  /** 停止实时变更订阅。 */
  function stopSubscription(): void {
    unsubscribe?.()
    unsubscribe = null
  }

  /** 按当前通道状态重设兜底定时刷新间隔。 */
  function scheduleTimer(): void {
    stopTimer()
    if (!isVisible.value || topicOf() === null) return
    const isLive =
      channel.subscribe !== undefined &&
      channel.connectionState?.value === 'open'
    timer = setInterval(
      bumpAll,
      isLive ? SAFETY_NET_DATASET_SERIES_MS : SERIES_REFRESH_MS,
    )
  }

  watch(
    () => [topicOf(), isVisible.value] as const,
    ([topic, visible]) => {
      stopSubscription()
      if (topic !== null && visible && channel.subscribe !== undefined) {
        const subscribe = createDatasetChangeSubscribe(channel, () => topic)
        unsubscribe = subscribe((events) => {
          for (const event of events) {
            slotOf(event.tableCode).value += 1
          }
        })
      }
      scheduleTimer()
    },
    { immediate: true },
  )
  watch(() => channel.connectionState?.value, scheduleTimer)

  /** 同步页面可见状态并在恢复前台时立即触发补刷。 */
  function followVisibility(): void {
    isVisible.value = !document.hidden
    if (isVisible.value) bumpAll()
  }

  document.addEventListener('visibilitychange', followVisibility)
  onScopeDispose(() => {
    stopTimer()
    stopSubscription()
    document.removeEventListener('visibilitychange', followVisibility)
  })
  return (tableCode: string) => slotOf(tableCode).value
}

/** 装配大屏运行时序列取数源所需的依赖端口。 */
export interface DashboardSeriesPorts {
  observeSeries?: RuntimeDataSource['observeSeries'] // 可选的页面内序列快照接收端
  readPoint: ReadPointSample // 点位快照读取器
  readBinding?: () => BindingValueReader // 可选的绑定值读取器
  connectionState?: () => ModuleConnectionState // 可选的实时通道连接态读取器
  seriesEpoch?: () => number // 可选的共享序列刷新节拍读取器
  datasetEpoch?: (tableCode: string) => number // 可选的按台账编码变更节拍读取器
}

/**
 * 向当前组件子树注入包含实时值与历史序列能力的运行时取数源。
 * @param ports 快照读取器、连接态与刷新节拍端口
 */
export function installDashboardSeries(ports: DashboardSeriesPorts): void {
  provideRuntimeData({
    readBinding:
      ports.readBinding ?? (() => createBindingReader(ports.readPoint)),
    ...(ports.connectionState === undefined
      ? {}
      : { connectionState: ports.connectionState }),
    readSeries: readDashboardSeries,
    ...(ports.observeSeries === undefined
      ? {}
      : { observeSeries: ports.observeSeries }),
    ...(ports.seriesEpoch === undefined
      ? {}
      : { seriesEpoch: ports.seriesEpoch }),
    ...(ports.datasetEpoch === undefined
      ? {}
      : { datasetEpoch: ports.datasetEpoch }),
  })
}

/** 只给测试用：让「模块只注册一次」这条判定回到初始状态。 */
export function __resetDashboardBootstrap(): void {
  modulesInstalled = false
}
