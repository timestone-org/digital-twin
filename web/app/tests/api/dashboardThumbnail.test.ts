/** @fileoverview 大屏缩略图读写接口、空值处理及错误码契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as thumbnails from '@/api/dashboardThumbnail'
import { toThumbnail } from '@/api/dashboardThumbnailWire'

const PLATFORM_PREFIX = '/api/v1/platform' // 平台服务接口前缀
const DATA_URL = 'data:image/jpeg;base64,AAAA' // 示例缩略图数据地址

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue({
    dashboard_id: 'db1',
    data: DATA_URL,
    updated_at: '2026-08-14T00:00:00Z',
  })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次请求的路径与配置。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 验证缩略图字段映射规则。 */
describe('线形映射', () => {
  /** 验证缩略图字段转换为小驼峰命名。 */
  it('字段名转成 camelCase', () => {
    expect(
      toThumbnail({
        dashboard_id: 'db1',
        data: DATA_URL,
        updated_at: '2026-08-14T00:00:00Z',
      }),
    ).toEqual({
      dashboardId: 'db1',
      data: DATA_URL,
      updatedAt: '2026-08-14T00:00:00Z',
    })
  })
})

/** 验证读取缩略图接口契约。 */
describe('读', () => {
  /** 验证读取缩略图使用平台前缀与正确子资源路径。 */
  it('打在 platform 前缀的子资源上', async () => {
    const found = await thumbnails.getDashboardThumbnail('db1')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1/thumbnail')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
    expect(found?.data).toBe(DATA_URL)
  })

  /** 验证缩略图不存在时返回空值。 */
  it('没存过时给 null，调用方据此显示占位图', async () => {
    requestMock.mockRejectedValueOnce(
      new client.BizError(41017, '没有缩略图', 404, 't1'),
    )

    expect(await thumbnails.getDashboardThumbnail('db1')).toBeNull()
  })

  /** 验证权限与传输错误继续向上抛出。 */
  it('没权限与服务端错继续往上抛，不伪装成「还没截过图」', async () => {
    requestMock.mockRejectedValueOnce(
      new client.BizError(40106, '没有权限', 403, 't1'),
    )
    await expect(thumbnails.getDashboardThumbnail('db1')).rejects.toThrow(
      client.BizError,
    )

    requestMock.mockRejectedValueOnce(new client.TransportError(0, '超时'))
    await expect(thumbnails.getDashboardThumbnail('db1')).rejects.toThrow(
      client.TransportError,
    )
  })
})

/** 验证写入缩略图接口契约。 */
describe('写', () => {
  /** 验证保存缩略图使用 PUT 提交数据地址。 */
  it('整份替换走 PUT，请求体里是 data URL', async () => {
    const saved = await thumbnails.saveDashboardThumbnail('db1', DATA_URL)
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1/thumbnail')
    expect(options.method).toBe('PUT')
    expect(options.body).toEqual({ data: DATA_URL })
    expect(saved.dashboardId).toBe('db1')
  })

  /** 验证保存缩略图时不附加幂等键请求头。 */
  it('整份替换本就幂等，不额外带幂等键', async () => {
    await thumbnails.saveDashboardThumbnail('db1', DATA_URL)

    expect('headers' in call()[1]).toBe(false)
  })
})

/** 验证缩略图相关错误码常量。 */
describe('错误码', () => {
  /** 验证缩略图缺失与超限错误码常量取值。 */
  it('没截过与图太大各有自己的码，按码分支不按文案', () => {
    expect(thumbnails.THUMBNAIL_NOT_FOUND_CODE).toBe(41017)
    expect(thumbnails.THUMBNAIL_TOO_LARGE_CODE).toBe(41018)
  })
})
