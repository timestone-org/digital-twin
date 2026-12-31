/** @fileoverview 陈旧集合成员不变时保持同一个对象，点位表不必每秒整表重渲。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import {
  STREAM_TIMEOUT_MS,
  useSampleFreshness,
} from '@/pages/Collect/scripts/useSampleFreshness'
import { harness } from '@/testing/hierarchyHarness'

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

/** 验证定时刷新期间 65 秒心跳窗口内不误判陈旧且保持集合引用稳定，超限后标旧。 */
it('每秒走一下表但成员没变时，staleKeys 还是同一个集合且能容忍 60 秒心跳周期', async () => {
  const { state, wrapper } = harness(() => useSampleFreshness(ref(true)))
  state.mark(['a'])
  const first = state.staleKeys.value
  await vi.advanceTimersByTimeAsync(1000)
  expect(state.staleKeys.value).toBe(first)
  await vi.advanceTimersByTimeAsync(64_000)
  expect(state.staleKeys.value.has('a')).toBe(false)
  expect(state.staleKeys.value).toBe(first)
  await vi.advanceTimersByTimeAsync(STREAM_TIMEOUT_MS - 65_000)
  expect(state.staleKeys.value.has('a')).toBe(true)
  const stale = state.staleKeys.value
  await vi.advanceTimersByTimeAsync(1000)
  expect(state.staleKeys.value).toBe(stale)
  state.mark(['a'])
  expect(state.staleKeys.value.size).toBe(0)
  const recovered = state.staleKeys.value
  state.mark(['a', 'b'])
  expect(state.staleKeys.value).toBe(recovered)
  state.reset()
  expect(state.staleKeys.value).toBe(recovered)
  wrapper.unmount()
})
