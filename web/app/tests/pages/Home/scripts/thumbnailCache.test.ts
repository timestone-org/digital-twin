/** @fileoverview 验证工作台缩略图缓存的请求合并、并发限流、容量淘汰及取消与清理行为。 */
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import * as api from '@/api/dashboardThumbnail'
import { createThumbnailCache } from '@/pages/Home/scripts/thumbnailCache'

afterEach(() => vi.restoreAllMocks())

/** 验证同版本合并请求、切换版本取消旧请求以及失败或清理后支持重新读取。 */
it('同版共用在途请求，换版立即撤销，失败和清空后可再读', async () => {
  const cache = createThumbnailCache()
  const result = { dashboardId: 'd', data: 'image', updatedAt: '' }
  const fetch = vi.spyOn(api, 'getDashboardThumbnail').mockResolvedValue(result)
  const first = cache.load('d', '1')
  expect(cache.load('d', '1')).toBe(first)
  const next = cache.load('d', '2')
  expect(fetch.mock.calls[0]?.[1]?.aborted).toBe(true)
  expect(await first).toBeNull()
  expect(await next).toBe('image')
  expect(await cache.load('d', '2')).toBe('image')
  expect(fetch).toHaveBeenCalledTimes(2)
  cache.clear()
  fetch.mockRejectedValueOnce(new Error('offline'))
  expect(await cache.load('d', '2')).toBeNull()
  expect(await cache.load('d', '2')).toBe('image')
  expect(fetch).toHaveBeenCalledTimes(4)
})

/** 验证并发上限控制及取消待处理读取请求。 */
it('两张在途时其余排队，项目切换只取消尚未完成的读取', async () => {
  const cache = createThumbnailCache()
  const fetch = vi.spyOn(api, 'getDashboardThumbnail').mockResolvedValue(null)
  const tasks = ['1', '2', '3', '4'].map((id) => cache.load(id, 'initial'))
  expect(fetch).toHaveBeenCalledTimes(2)
  cache.cancelPending()
  expect(await Promise.all(tasks)).toEqual([null, null, null, null])
  await flushPromises()
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(fetch.mock.calls.every(([, signal]) => signal?.aborted)).toBe(true)
})

/** 验证缓存超出容量时淘汰最早的条目。 */
it('缓存达到一页容量后淘汰最早的条目', async () => {
  const cache = createThumbnailCache()
  const fetch = vi
    .spyOn(api, 'getDashboardThumbnail')
    .mockResolvedValue({ dashboardId: 'd', data: 'image', updatedAt: '' })
  for (let i = 0; i < 61; i++) await cache.load(String(i), 'v')
  await cache.load('0', 'v')
  expect(fetch).toHaveBeenCalledTimes(62)
})
