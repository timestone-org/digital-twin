/** @fileoverview 点位快照缓存：同一点位再来一帧画面要跟着变，一帧多点不能每点复制一整份表。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import type { PointSample, PointValueListener } from '@dt/contracts'

import {
  usePointSamples,
  type PointSamples,
} from '@/composables/usePointSamples'

let onValue: PointValueListener | null = null

function sample(value: number): PointSample {
  return { state: 'ok', value, timestampMs: 0, quality: 'good' }
}

function mountHost(initialKeys: string[]) {
  const keys = ref<string[]>(initialKeys)
  const box: PointSamples[] = []
  const wrapper = mount(
    defineComponent({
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

function host(keys: string[]): PointSamples {
  return mountHost(keys).points
}

function push(key: string, value: number): void {
  if (onValue === null) throw new Error('没订上')
  onValue(key, sample(value))
}

const NativeMap = globalThis.Map

afterEach(() => {
  globalThis.Map = NativeMap
})

describe('usePointSamples', () => {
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

  it('一帧 500 个点不会每点复制一整份表', () => {
    const keys = Array.from({ length: 500 }, (_, at) => `k${at}`)
    const points = host(keys)
    let constructed = 0
    class CountingMap<K, V> extends NativeMap<K, V> {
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
})
