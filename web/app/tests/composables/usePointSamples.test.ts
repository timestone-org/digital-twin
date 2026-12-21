/** @fileoverview 验证点位快照缓存对响应性更新、批量写入开销与退订清理的行为。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import type { PointSample, PointValueListener } from '@dt/contracts'

import {
  usePointSamples,
  type PointSamples,
} from '@/composables/usePointSamples'

let onValue: PointValueListener | null = null

/**
 * 构造指定数值的正常点位样本。
 * @param value 点位数值
 */
function sample(value: number): PointSample {
  return { state: 'ok', value, timestampMs: 0, quality: 'good' }
}

/**
 * 挂载使用点位快照缓存的测试宿主组件并返回控制句柄。
 * @param initialKeys 初始订阅的点位键列表
 */
function mountHost(initialKeys: string[]) {
  const keys = ref<string[]>(initialKeys)
  const box: PointSamples[] = []
  const wrapper = mount(
    defineComponent({
      /** 初始化点位快照订阅宿主。 */
      setup() {
        box.push(
          usePointSamples(
            () => keys.value,
            () => 'screen-1',
            (_keys, listener) => {
              onValue = listener
              return () => undefined
            },
          ),
        )
        return () => h('div')
      },
    }),
  )
  const points = box[0]
  if (points === undefined) throw new Error('没挂上')
  return { wrapper, keys, points }
}

/**
 * 挂载测试宿主并直接返回点位快照句柄。
 * @param keys 初始订阅的点位键列表
 */
function host(keys: string[]): PointSamples {
  return mountHost(keys).points
}

/**
 * 向当前已注册监听器推送一条点位样本。
 * @param key 点位键
 * @param value 点位数值
 */
function push(key: string, value: number): void {
  if (onValue === null) throw new Error('没订上')
  onValue(key, sample(value))
}

const NativeMap = globalThis.Map

afterEach(() => {
  globalThis.Map = NativeMap
})

/** 点位快照缓存行为测试。 */
describe('usePointSamples', () => {
  /** 验证同一点位收到新样本时触发读取它的计算属性更新。 */
  it('同一点位第二帧到了，读它的 computed 跟着重算', () => {
    const points = host(['k'])
    const shown = computed(() => {
      const read = points.read('k')
      return read?.state === 'ok' ? read.value : undefined
    })
    push('k', 1)
    expect(shown.value).toBe(1)
    push('k', 2)
    expect(shown.value).toBe(2)
  })

  /** 验证批量推送多点位样本时不会逐点重建整个映射表。 */
  it('一帧 500 个点不会每点复制一整份表', () => {
    const keys = Array.from({ length: 500 }, (_, at) => `k${at}`)
    const points = host(keys)
    let constructed = 0
    /** 统计构造次数的 Map 派生测试类。 */
    class CountingMap<K, V> extends NativeMap<K, V> {
      /**
       * 创建 Map 实例并累加构造计数。
       * @param entries 初始键值对集合
       */
      constructor(entries?: Iterable<readonly [K, V]> | null) {
        super(entries)
        constructed += 1
      }
    }
    globalThis.Map = CountingMap
    for (const [at, key] of keys.entries()) push(key, at)
    globalThis.Map = NativeMap
    expect(constructed).toBeLessThan(5)
    expect(points.sampleCount.value).toBe(500)
  })

  /** 验证切换订阅清单时清除已退订点位并保留仍在订阅的快照。 */
  it('同屏切换点位清单时清理已退订的旧点位，保留仍在订的点位快照', async () => {
    const { wrapper, keys, points } = mountHost(['k1', 'k2'])
    const readingK1 = computed(() => points.read('k1'))
    push('k1', 11)
    push('k2', 22)
    expect(points.sampleCount.value).toBe(2)
    expect(readingK1.value).toMatchObject({ state: 'ok', value: 11 })

    keys.value = ['k2', 'k3']
    await wrapper.vm.$nextTick()

    expect(points.read('k1')).toBeUndefined()
    expect(readingK1.value).toBeUndefined()
    expect(points.read('k2')).toMatchObject({ state: 'ok', value: 22 })
    expect(points.sampleCount.value).toBe(1)

    keys.value = ['k1', 'k2']
    await wrapper.vm.$nextTick()
    expect(points.read('k1')).toBeUndefined()

    keys.value = []
    await wrapper.vm.$nextTick()
    expect(points.read('k2')).toBeUndefined()
    expect(points.sampleCount.value).toBe(0)
    wrapper.unmount()
  })

  /** 验证单点位刷新仅触发读取该点位的计算属性重算而不惊动无关点位。 */
  it('单点位更新只重算读取该点位的 computed，不触发其他点位重算', () => {
    const points = host(['k1', 'k2'])
    let k1Runs = 0
    let k2Runs = 0
    const viewK1 = computed(() => {
      k1Runs += 1
      const read = points.read('k1')
      return read?.state === 'ok' ? read.value : undefined
    })
    const viewK2 = computed(() => {
      k2Runs += 1
      const read = points.read('k2')
      return read?.state === 'ok' ? read.value : undefined
    })
    push('k1', 1)
    push('k2', 10)
    expect(viewK1.value).toBe(1)
    expect(viewK2.value).toBe(10)
    const baselineK2Runs = k2Runs

    push('k1', 2)
    push('k1', 3)
    expect(viewK1.value).toBe(3)
    expect(viewK2.value).toBe(10)
    expect(k1Runs).toBeGreaterThan(1)
    expect(k2Runs).toBe(baselineK2Runs)
  })

  /** 验证作用域切空再切回原作用域后，既有计算属性仍能响应新到达的样本。 */
  it('作用域切空再切回后，既有 computed 仍能收到后续样本更新', async () => {
    const scope = ref('screen-1')
    const box: PointSamples[] = []
    const wrapper = mount(
      defineComponent({
        /** 挂载可动态切换作用域的测试宿主。 */
        setup() {
          box.push(
            usePointSamples(
              () => ['k1'],
              () => scope.value,
              (_keys, listener) => {
                onValue = listener
                return () => undefined
              },
            ),
          )
          return () => h('div')
        },
      }),
    )
    const points = box[0]
    if (points === undefined) throw new Error('没挂上')
    const shown = computed(() => {
      const read = points.read('k1')
      return read?.state === 'ok' ? read.value : undefined
    })

    push('k1', 10)
    expect(shown.value).toBe(10)

    scope.value = ''
    await wrapper.vm.$nextTick()
    expect(shown.value).toBeUndefined()

    scope.value = 'screen-1'
    await wrapper.vm.$nextTick()
    expect(shown.value).toBeUndefined()

    push('k1', 28)
    expect(shown.value).toBe(28)
    wrapper.unmount()
  })
})
