/**
 * @fileoverview 一批点位的实时快照缓存：跟着「当前是哪张屏 + 要订哪些点位」重订，收到就记一份。
 *
 * ⚠ 换一批点位要先退旧订阅：不退的话每改一次绑定就多挂一份，
 * 一张开一天的大屏能攒出几百份，表现是「越用越卡」。
 * ⚠ 换一张屏也要重订，哪怕点位表一模一样：订阅的主题是订阅**那一刻**从
 * `createPointSubscribe` 里取的屏级主题，而总览屏与明细屏绑同一批点位是常态。
 * 只看点位表的话，人已经在 B 屏、订阅还挂在 A 的主题上——画面照样有值
 * （同一批点位），坏的是 hub 那边观看者永远算在 A 头上、publisher 为一张没人看的
 * 屏一直推，而 A 一改绑定 B 屏当场没数据，且现场看不出这跟改 A 有什么关系。
 * 各页传入自己的订阅函数，工作区的其它页签不会影响本页重订。
 */

import {
  computed,
  getCurrentInstance,
  onActivated,
  onDeactivated,
  onUnmounted,
  ref,
  shallowRef,
  triggerRef,
  watch,
  type Ref,
} from 'vue'
import type {
  ModuleConnectionState,
  PointSample,
  Unsubscribe,
} from '@dt/contracts'

import { useWorkspacePage } from '@/features/workspace/context'
import type { ReadPointSample } from '@/runtime/bindingReader'

import type { SubscribePoints } from '@/runtime/pointStream'

/** 重订依据里「屏」与「点位表」之间的分隔符，点位身份里不会出现它。 */
const SCOPE_SEPARATOR = '\n'

export interface PointSamples {
  /** 收到过读数的点位数，供状态条显示。 */
  sampleCount: Ref<number>
  /**
   * 取一个点位当前的快照；没收到过给 undefined。
   * ⚠ 每次调用都现取：把它在 computed 外面取好再传下去，值再变也不会重算。
   */
  read: ReadPointSample
}

/**
 * 订上这批点位并缓存它们的快照。须在 setup 内调用。
 * @param keys 当前要订的点位身份，**定序**——次序抖动会让这里反复退订重订
 * @param scope 当前的大屏 id 或公开令牌
 * @param subscribe 该页的订阅入口
 * @param currentConnection 编辑器连接状态；断开时清空本次连接的读数
 */
export function usePointSamples(
  keys: () => readonly string[],
  scope: () => string,
  subscribe: SubscribePoints | undefined,
  currentConnection?: () => ModuleConnectionState | undefined,
): PointSamples {
  const store = new Map<string, PointSample>()
  const samples = shallowRef(store)
  const sampleCount = shallowRef(0)
  let stop: Unsubscribe | null = null
  // ⚠ 初值取不到的哨兵用 null 而不是空串：空串是「还没打开任何一张屏」这个真值
  let subscribedScope: string | null = null

  function record(nodeKey: string, sample: PointSample): void {
    const state = currentConnection?.()
    if (state !== undefined && state !== 'open') return
    // ⚠ 就地 set 之后必须 triggerRef：shallowRef 只认引用变化，不触发的话画面上的值
    // 永远停在第一帧；也不能每点复制一份表，一帧几百个点就是几百次整表拷贝
    store.set(nodeKey, sample)
    sampleCount.value = store.size
    triggerRef(samples)
  }

  /**
   * ⚠ 换屏或断线时清空全部快照，防止上一屏或断线旧读数冒充新首帧；
   * 同屏改点位表时只清理已退订点位，保留仍在订的点位避免整屏闪烁。
   */
  function forgetSamples(): void {
    store.clear()
    sampleCount.value = 0
    triggerRef(samples)
  }

  function pruneRemovedSamples(wanted: readonly string[]): void {
    const keep = new Set(wanted)
    let removed = false
    for (const key of store.keys()) {
      if (!keep.has(key)) {
        store.delete(key)
        removed = true
      }
    }
    if (removed) {
      sampleCount.value = store.size
      triggerRef(samples)
    }
  }

  function resubscribe(nextScope: string, wanted: readonly string[]): void {
    stop?.()
    stop = null
    if (nextScope !== subscribedScope) {
      subscribedScope = nextScope
      forgetSamples()
    } else {
      pruneRemovedSamples(wanted)
    }
    if (wanted.length > 0 && subscribe !== undefined)
      stop = subscribe(wanted, record)
  }

  const workspacePage =
    getCurrentInstance() !== null ? useWorkspacePage() : null
  const isKeepAliveActive = ref(true)
  if (getCurrentInstance() !== null) {
    onActivated(() => {
      isKeepAliveActive.value = true
    })
    onDeactivated(() => {
      isKeepAliveActive.value = false
    })
  }
  const isPageActive = computed(
    () => isKeepAliveActive.value && workspacePage?.active.value !== false,
  )

  watch(
    () =>
      [isPageActive.value ? '1' : '0', scope(), keys().join(' ')].join(
        SCOPE_SEPARATOR,
      ),
    () => {
      if (!isPageActive.value) {
        stop?.()
        stop = null
        return
      }
      resubscribe(scope(), keys())
    },
    { immediate: true },
  )

  watchConnection(currentConnection, forgetSamples)

  onUnmounted(() => {
    stop?.()
    stop = null
    forgetSamples()
  })

  return { sampleCount, read: (nodeKey) => samples.value.get(nodeKey) }
}

function watchConnection(
  currentConnection: (() => ModuleConnectionState | undefined) | undefined,
  forgetSamples: () => void,
): void {
  if (currentConnection !== undefined) {
    watch(
      currentConnection,
      (state) => {
        if (state !== undefined && state !== 'open') forgetSamples()
      },
      { immediate: true, flush: 'sync' },
    )
  }
}
