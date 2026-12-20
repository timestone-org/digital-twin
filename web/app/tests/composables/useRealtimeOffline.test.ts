/** @fileoverview 验证实时连接离线状态的宽限延迟、持续提示、恢复清除及卸载清理行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, type Ref } from 'vue'

import {
  OFFLINE_GRACE_MS,
  useRealtimeOffline,
} from '@/composables/useRealtimeOffline'

const isConnected = ref(true)

vi.mock('@/composables/useRealtimeChannel', () => ({
  /** 提供模拟的实时连接通道句柄。 */
  useRealtimeChannel: () => ({
    isConnected,
    /** 返回空退订回调。 */
    subscribe: () => () => undefined,
  }),
}))

const mounted: ReturnType<typeof mount>[] = []

/** 挂载使用离线状态监测的测试宿主组件并返回离线状态引用。 */
function mountOffline(): Ref<boolean> {
  let created: Ref<boolean> | null = null
  const host = defineComponent({
    /** 初始化离线状态监测。 */
    setup() {
      created = useRealtimeOffline()
      return () => h('div')
    },
  })
  mounted.push(mount(host))
  if (created === null) throw new Error('composable 还没装起来')
  return created
}

/**
 * 将连接置为断开并推进虚拟时钟指定时长。
 * @param ms 持续断开的毫秒数
 */
async function dropFor(ms: number): Promise<void> {
  isConnected.value = false
  await nextTick()
  await vi.advanceTimersByTimeAsync(ms)
}

beforeEach(() => {
  vi.useFakeTimers()
  isConnected.value = true
})

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.unmount()
  vi.useRealTimers()
})

/** 离线提示触发时机测试。 */
describe('什么时候报', () => {
  /** 验证保持连接时不标记为离线。 */
  it('连着的时候什么都不报', () => {
    expect(mountOffline().value).toBe(false)
  })

  /** 验证断连时间未超过宽限期时不标记为离线。 */
  it('刚断的那一下不报：抖一下就闪一条红条是纯噪音', async () => {
    const isOffline = mountOffline()

    await dropFor(OFFLINE_GRACE_MS - 1)

    expect(isOffline.value).toBe(false)
  })

  /** 验证断连达到宽限期后标记为离线。 */
  it('断够了宽限期才报', async () => {
    const isOffline = mountOffline()

    await dropFor(OFFLINE_GRACE_MS)

    expect(isOffline.value).toBe(true)
  })

  /** 验证宽限期内恢复连接时不会触发离线提示。 */
  it('宽限期内连回来就当没发生过', async () => {
    const isOffline = mountOffline()

    await dropFor(OFFLINE_GRACE_MS - 1)
    isConnected.value = true
    await nextTick()
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS * 2)

    expect(isOffline.value).toBe(false)
  })
})

/** 离线提示清除时机测试。 */
describe('什么时候收', () => {
  /** 验证进入离线态后不会随时间自动清除，仅在重连后恢复。 */
  it('只有真连上才收，不会自己淡掉', async () => {
    const isOffline = mountOffline()

    await dropFor(OFFLINE_GRACE_MS)
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS * 100)
    expect(isOffline.value).toBe(true)

    isConnected.value = true
    await nextTick()

    expect(isOffline.value).toBe(false)
  })

  /** 验证反复断连与恢复后仍能准确反映最新离线状态。 */
  it('反复断连不会漏掉最后那一次的状态', async () => {
    const isOffline = mountOffline()

    await dropFor(OFFLINE_GRACE_MS)
    isConnected.value = true
    await nextTick()
    await dropFor(OFFLINE_GRACE_MS)

    expect(isOffline.value).toBe(true)
  })
})

/** 离线监测卸载清理测试。 */
describe('清理', () => {
  /** 验证组件卸载后定时器到期不会再更新离线状态。 */
  it('卸载后到点的定时器不再写状态', async () => {
    const isOffline = mountOffline()

    isConnected.value = false
    await nextTick()
    mounted.pop()?.unmount()
    await vi.advanceTimersByTimeAsync(OFFLINE_GRACE_MS * 2)

    expect(isOffline.value).toBe(false)
  })
})
