/** @fileoverview 工作台图片合并请求、限流和会话清理。 */
import { afterEach, expect, it, vi } from 'vitest'
import { flushPromises } from '@vue/test-utils'
import * as api from '@/api/dashboardThumbnail'
import { createThumbnailCache } from '@/pages/Home/scripts/thumbnailCache'

afterEach(() => vi.restoreAllMocks())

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

it('缓存达到一页容量后淘汰最早的条目', async () => {
  const cache = createThumbnailCache()
  const fetch = vi
    .spyOn(api, 'getDashboardThumbnail')
    .mockResolvedValue({ dashboardId: 'd', data: 'image', updatedAt: '' })
  for (let i = 0; i < 61; i++) await cache.load(String(i), 'v')
  await cache.load('0', 'v')
  expect(fetch).toHaveBeenCalledTimes(62)
})
