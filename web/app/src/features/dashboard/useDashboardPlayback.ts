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
import {
  createPointSubscribe,
  type PointChannel,
  type SubscribePoints,
} from '@/runtime/pointStream'
import { useDashboardRoamNavigation } from './dashboardRoamNavigation'
import { loadInteractions } from './loadInteractions'

interface DisplayDocument {
  nodes: readonly DashboardNodeView[]
  chromeJson: Record<string, unknown>
}

interface PlaybackDocument<T extends DisplayDocument> {
  dashboard: Readonly<Ref<T | null>>
  loading: Readonly<Ref<boolean>>
  error: Readonly<Ref<string | null>>
}

interface PlaybackNavigation<T extends DisplayDocument> {
  requested: () => string
  handleOf: (document: T) => string
  push: (target: string) => Promise<unknown>
  replace: (target: string) => Promise<unknown>
}

interface PlaybackSources extends Omit<DashboardRuntimePorts, 'subscribe'> {
  channel: PointChannel & {
    connectionState: Readonly<Ref<ModuleConnectionState>>
  }
  topic: (handle: string) => string
  readLatest?: typeof readPublicDatasetLatest
}

/** 下级 provider 的订阅跟随创建它的文档；返回该文档时恢复，退订或卸载时终止。 */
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

/** 即时点位与台账标量使用同一份已就绪的文档身份。 */
function usePlaybackValues(
  nodes: Readonly<Ref<readonly DashboardNodeView[]>>,
  displayedHandle: Readonly<Ref<string>>,
  readyHandle: Readonly<Ref<string>>,
  sources: PlaybackSources,
) {
  const { channel, topic, readLatest, ...history } = sources
  const subscribe = createPointSubscribe(channel, () =>
    readyHandle.value === '' ? null : topic(readyHandle.value),
  )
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

/** 绑定一个运行页；登录态以大屏 id 定位，公开态以取得文档的票据定位。 */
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
