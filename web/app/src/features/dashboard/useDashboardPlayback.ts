/** @fileoverview 运行页按展示中的文档装配联动、漫游与读数，换屏期间暂停取数。 */
import type { DashboardNodeView, ModuleConnectionState } from '@dt/contracts'
import { getModule } from '@dt/modules'
import { createInteractionRuntime, INTERACTION_KEY } from '@dt/runtime'
import { computed, effectScope, provide, watch, type Ref } from 'vue'

import type { readPublicDatasetLatest } from '@/api/publicDatasetLatest'
import {
  installDashboardDataSources,
  type DashboardRuntimePorts,
} from '@/bootstrap/dashboard'
import { useDashboardValues } from '@/composables/useDashboardValues'
import { createDatasetSubscribe } from '@/runtime/datasetStream'
import {
  createPointSubscribe,
  type PointChannel,
  type SubscribePoints,
} from '@/runtime/pointStream'
import { useDashboardRoamNavigation } from './dashboardRoamNavigation'
import { loadInteractions } from './loadInteractions'

/** 可用于运行页展示的大屏文档结构。 */
interface DisplayDocument {
  nodes: readonly DashboardNodeView[]
  chromeJson: Record<string, unknown>
}

/** 运行页文档加载状态。 */
interface PlaybackDocument<T extends DisplayDocument> {
  dashboard: Readonly<Ref<T | null>>
  loading: Readonly<Ref<boolean>>
  error: Readonly<Ref<string | null>>
}

/** 运行页导航与文档标识适配接口。 */
interface PlaybackNavigation<T extends DisplayDocument> {
  requested: () => string
  handleOf: (document: T) => string
  push: (target: string) => Promise<unknown>
  replace: (target: string) => Promise<unknown>
}

/** 运行页数据来源端口配置。 */
interface PlaybackSources extends Omit<DashboardRuntimePorts, 'subscribe'> {
  channel: PointChannel & {
    connectionState: Readonly<Ref<ModuleConnectionState>>
  }
  topic: (handle: string) => string
  readLatest?: typeof readPublicDatasetLatest
}

/**
 * 包装点位订阅函数，使其仅在创建时所属文档处于就绪状态时保持活跃。
 * @param displayed 当前展示文档标识读取器
 * @param ready 当前就绪文档标识读取器
 * @param subscribe 点位订阅函数
 */
function useDocumentProvider(
  displayed: () => string,
  ready: () => string,
  subscribe: SubscribePoints,
): SubscribePoints {
  const scope = effectScope()
  return (keys, listener) => {
    const owner = displayed()
    if (owner === '' || !scope.active) return () => undefined
    return (
      scope.run(() =>
        watch(
          ready,
          (current, _, onCleanup) => {
            if (current === owner) onCleanup(subscribe(keys, listener))
          },
          { immediate: true, flush: 'sync' },
        ),
      ) ?? (() => undefined)
    )
  }
}

/**
 * 为运行页装配实时点位与历史数据读取能力。
 * @param nodes 当前文档节点列表
 * @param displayedHandle 当前展示文档标识
 * @param readyHandle 当前就绪文档标识
 * @param sources 数据来源端口配置
 */
function usePlaybackValues(
  nodes: Readonly<Ref<readonly DashboardNodeView[]>>,
  displayedHandle: Readonly<Ref<string>>,
  readyHandle: Readonly<Ref<string>>,
  sources: PlaybackSources,
) {
  const { channel, topic, readLatest, ...history } = sources
  /** 解析当前就绪文档对应的实时订阅主题。 */
  const currentTopic = () =>
    readyHandle.value === '' ? null : topic(readyHandle.value)
  const subscribe = createPointSubscribe(channel, currentTopic)
  const subscribeDataset = createDatasetSubscribe(channel, currentTopic)
  installDashboardDataSources({
    ...history,
    subscribe: useDocumentProvider(
      () => displayedHandle.value,
      () => readyHandle.value,
      subscribe,
    ),
  })
  return useDashboardValues(
    () => nodes.value,
    () => readyHandle.value,
    {
      subscribe,
      subscribeDataset,
      connectionState: () => channel.connectionState.value,
      ...(readLatest === undefined
        ? {}
        : {
            readDatasetLatest: (keys, signal) =>
              readLatest(readyHandle.value, keys, signal),
          }),
    },
  )
}

/**
 * 绑定运行页的联动、漫游导航与实时读数上下文。
 * @param doc 文档加载状态
 * @param navigation 导航与文档标识适配
 * @param sources 数据来源端口配置
 */
export function useDashboardPlayback<T extends DisplayDocument>(
  doc: PlaybackDocument<T>,
  navigation: PlaybackNavigation<T>,
  sources: PlaybackSources,
) {
  const displayedHandle = computed(() =>
    doc.dashboard.value === null
      ? ''
      : navigation.handleOf(doc.dashboard.value),
  )
  const readyHandle = computed(() =>
    doc.loading.value || navigation.requested() !== displayedHandle.value
      ? ''
      : displayedHandle.value,
  )
  const nodes = computed(() => doc.dashboard.value?.nodes ?? [])
  const values = usePlaybackValues(nodes, displayedHandle, readyHandle, sources)
  const navigate = useDashboardRoamNavigation({
    routeHandle: navigation.requested,
    loadedHandle: () => readyHandle.value,
    loadError: () => doc.error.value,
    push: navigation.push,
    replace: navigation.replace,
  })
  const interaction = createInteractionRuntime({
    navigate,
    currentHandle: () => displayedHandle.value,
  })
  provide(INTERACTION_KEY, {
    ...interaction,
    /** 获取当前是否需要保持激活值（换屏未就绪期间为 true）。 */
    get holdActiveValue() {
      return readyHandle.value === ''
    },
  })
  watch(
    doc.dashboard,
    (current) => {
      loadInteractions(
        interaction,
        current?.chromeJson ?? {},
        nodes.value,
        getModule,
      )
    },
    { immediate: true },
  )
  return { nodes, displayedHandle, readyHandle, interaction, values }
}
