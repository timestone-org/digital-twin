/** @fileoverview 导航与页面共享层级图探测，下一次读取仍发请求。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as api from '@/api/hierarchy'
import { useHierarchyCapabilitiesStore } from '@/stores/hierarchyCapabilities'
import { deferred } from '../../src/testing/hierarchyHarness'
import type { HierarchyCapabilities } from '@dt/contracts'
vi.mock('@/api/hierarchy')
beforeEach(() => setActivePinia(createPinia()))
afterEach(() => vi.resetAllMocks())
const result: HierarchyCapabilities = {
  is_enabled: true,
  max_nodes: 300,
  max_edges: 2000,
  history_limit: 50,
}
/** 验证并发探测复用同一次请求且后续调用重新发起探测。 */
it('合并同时发出的探测，后续请求不会复用在线状态', async () => {
  const first = deferred<HierarchyCapabilities>()
  vi.mocked(api.capabilities)
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(result)
  const store = useHierarchyCapabilitiesStore(),
    navigation = store.load(),
    page = store.load()
  expect(api.capabilities).toHaveBeenCalledTimes(1)
  first.resolve(result)
  expect(await Promise.all([navigation, page])).toEqual([result, result])
  await store.load()
  expect(api.capabilities).toHaveBeenCalledTimes(2)
  store.$dispose()
})
/** 验证探测失败会置为不可用且允许后续重新探测恢复。 */
it('探测失败标记入口不可用，同时允许下次重新检查', async () => {
  vi.mocked(api.capabilities)
    .mockResolvedValueOnce(result)
    .mockRejectedValueOnce(new Error('服务不可用'))
    .mockResolvedValueOnce(result)
  const store = useHierarchyCapabilitiesStore()
  await store.load()
  expect(store.isAvailable).toBe(true)
  await expect(store.load()).rejects.toThrow('服务不可用')
  expect(store.isAvailable).toBe(false)
  expect(await store.load()).toEqual(result)
  expect(store.isAvailable).toBe(true)
  store.$dispose()
})
