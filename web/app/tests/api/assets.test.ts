/**
 * @fileoverview 锁住素材面每个端点的路径与前缀。
 *
 * ⚠ 这一条是有代价才补上的：前缀漏了的话，客户端会拿缺省的 auth 前缀再拼一次，
 * 打出 `/api/v1/auth/api/v1/platform/assets`——这个地址在边缘**有人接**
 * （auth-server），于是回来的是一个 403 的 HTML 页，前端只说得出一句
 * 「服务端响应格式异常」，看着像后端坏了。整页的挂载测试挡不住它：那一层
 * 把 `@/api/assets` 整个替身掉了，URL 是怎么拼的根本没人跑过。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as assets from '@/api/assets'
import * as client from '@/api/client'
import * as upload from '@/api/upload'

const PLATFORM_PREFIX = '/api/v1/platform'

let requestData: ReturnType<typeof vi.fn<typeof client.requestData>>
let request: ReturnType<typeof vi.fn<typeof client.request>>

const ASSET_WIRE = {
  id: 'a1',
  ref: 'asset:a1',
  kind: 'image',
  name: '图.png',
  content_type: 'image/png',
  size_bytes: 10,
  checksum: 'x',
  created_at: '2026-08-15T00:00:00.000Z',
  created_by: 'me',
}

beforeEach(() => {
  requestData = vi.fn<typeof client.requestData>().mockResolvedValue([])
  request = vi.fn<typeof client.request>().mockResolvedValue(null)
  vi.spyOn(client, 'requestData').mockImplementation(requestData)
  vi.spyOn(client, 'request').mockImplementation(request)
})

afterEach(() => {
  vi.restoreAllMocks()
})

function lastCall(
  spy: ReturnType<typeof vi.fn>,
): [string, Record<string, unknown>] {
  const args = spy.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

describe('素材面的前缀', () => {
  it('列素材打在 platform 前缀的 /assets 上', async () => {
    await assets.listAssets()
    const [path, options] = lastCall(requestData)

    expect(path).toBe('/assets')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
  })

  it('类型目录、详情、直传凭证、确认、删除也都在 platform 前缀上', async () => {
    requestData.mockResolvedValue([])
    await assets.listAssetKinds()
    expect(lastCall(requestData)[0]).toBe('/assets/kinds')

    requestData.mockResolvedValue(ASSET_WIRE)
    await assets.getAsset('a1')
    expect(lastCall(requestData)[0]).toBe('/assets/a1')

    requestData.mockResolvedValue({
      asset_id: 'a1',
      url: '/oss/',
      fields: {},
      expires_seconds: 300,
    })
    await assets.presignUpload(
      'image',
      new File(['x'], 'a.png', { type: 'image/png' }),
    )
    expect(lastCall(requestData)[0]).toBe('/assets:presign-upload')

    requestData.mockResolvedValue(ASSET_WIRE)
    await assets.finalizeUpload('a1', '图.png')
    expect(lastCall(requestData)[0]).toBe('/assets/a1:finalize')

    await assets.deleteAsset('a1')
    expect(lastCall(request)[0]).toBe('/assets/a1')

    // 一个都不许漏：漏掉的那个会静默打到 auth-server 上
    const bases = [...requestData.mock.calls, ...request.mock.calls].map(
      (args) => (args[1] as { baseUrl?: string } | undefined)?.baseUrl,
    )
    expect(bases.every((base) => base === PLATFORM_PREFIX)).toBe(true)
  })

  it('分页与关键词都走 query，不自己拼查询串', async () => {
    await assets.listAssets('image', { limit: 50, offset: 100, q: '机组' })

    expect(lastCall(requestData)[0]).toBe('/assets')
    expect(lastCall(requestData)[1].query).toEqual({
      kind: 'image',
      q: '机组',
      limit: 50,
      offset: 100,
    })
  })

  it('空关键词收成 undefined，不发一个 `q=` 出去', async () => {
    await assets.listAssets('image', { q: '' })

    // 服务端把 `q=` 当「不筛」，原样发的话同一份结果对应两个不同的 URL
    expect(lastCall(requestData)[1].query).toEqual({
      kind: 'image',
      q: undefined,
      limit: undefined,
      offset: undefined,
    })
  })

  it('不给类型与分页时不下发一串 undefined', async () => {
    await assets.listAssets()

    expect(lastCall(requestData)[1].query).toEqual({
      kind: undefined,
      q: undefined,
      limit: undefined,
      offset: undefined,
    })
  })

  it('改名走 PATCH，打在这个素材自己的路径上', async () => {
    requestData.mockResolvedValue(ASSET_WIRE)

    await assets.renameAsset('a1', '新名')

    const [path, options] = lastCall(requestData)
    expect(path).toBe('/assets/a1')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ name: '新名' })
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
  })

  it('删除用 DELETE，且走不要求 data 的那条', async () => {
    await assets.deleteAsset('a1')

    expect(lastCall(request)[1].method).toBe('DELETE')
  })
})

it('对象存储完成直传后才进入校验阶段，再以素材 ID 确认', async () => {
  requestData.mockResolvedValueOnce({
    asset_id: 'a1',
    url: '/oss/',
    fields: {},
    expires_seconds: 900,
  })
  requestData.mockResolvedValueOnce(ASSET_WIRE)
  const order: string[] = []
  vi.spyOn(upload, 'postUploadForm').mockImplementation(() => {
    order.push('直传完成')
    return Promise.resolve()
  })

  await assets.uploadAsset(
    'image',
    new File(['x'], '图.png', { type: 'image/png' }),
    {
      onConfirming: () => {
        expect(requestData).toHaveBeenCalledTimes(1)
        order.push('开始校验')
      },
    },
  )

  expect(order).toEqual(['直传完成', '开始校验'])
  expect(lastCall(requestData)[0]).toBe('/assets/a1:finalize')
})

it('重新上传先直传再确认原 ID，确认不发送新文件名', async () => {
  requestData.mockResolvedValue({ ...ASSET_WIRE, kind: 'model', variants: [] })
  const original = await assets.getAsset('a1')
  requestData.mockReset()
  requestData.mockResolvedValueOnce({
    asset_id: 'upload1',
    url: '/oss/',
    fields: { key: 'staging/replacements/a1/upload1' },
    expires_seconds: 900,
  })
  requestData.mockResolvedValueOnce({
    ...ASSET_WIRE,
    kind: 'model',
    checksum: 'new',
    variants: [],
  })
  const bytes = vi.spyOn(upload, 'postUploadForm').mockResolvedValue()
  const file = new File(['new'], 'different.glb')
  const saved = await assets.replaceAssetFile(original, file)
  expect(requestData.mock.calls[0]).toEqual([
    '/assets/a1:presign-replacement',
    {
      baseUrl: PLATFORM_PREFIX,
      method: 'POST',
      body: {
        kind: 'model',
        content_type: 'application/octet-stream',
        size_bytes: 3,
      },
    },
  ])
  expect(bytes).toHaveBeenCalledWith(
    '/oss/',
    { key: 'staging/replacements/a1/upload1' },
    file,
    {},
  )
  expect(requestData.mock.calls[1]).toEqual([
    '/assets/a1:replace',
    {
      baseUrl: PLATFORM_PREFIX,
      method: 'POST',
      body: { upload_id: 'upload1', expected_checksum: 'x' },
    },
  ])
  expect(saved.id).toBe(original.id)
  expect(saved.name).toBe(original.name)
})

it('直传失败时不确认替换', async () => {
  requestData.mockResolvedValue({ ...ASSET_WIRE, kind: 'model', variants: [] })
  const original = await assets.getAsset('a1')
  requestData.mockReset()
  requestData.mockResolvedValue({
    asset_id: 'upload1',
    url: '/oss/',
    fields: {},
    expires_seconds: 900,
  })
  vi.spyOn(upload, 'postUploadForm').mockRejectedValue(new Error('网络中断'))
  await expect(
    assets.replaceAssetFile(original, new File(['new'], 'different.glb')),
  ).rejects.toThrow('网络中断')
  expect(requestData).toHaveBeenCalledTimes(1)
})

describe('clampAssetName', () => {
  it('不超过上限原样返回', () => {
    expect(assets.clampAssetName('泵.png')).toBe('泵.png')
  })

  it('超长时截到上限并保住扩展名', () => {
    const long = `audit-${'L'.repeat(130)}.png`
    const clamped = assets.clampAssetName(long)
    expect(Array.from(clamped)).toHaveLength(assets.ASSET_NAME_MAX_LEN)
    expect(clamped.endsWith('.png')).toBe(true)
  })

  it('按字符而不是 UTF-16 单元数', () => {
    const clamped = assets.clampAssetName(`${'😀'.repeat(200)}.svg`)
    expect(Array.from(clamped)).toHaveLength(assets.ASSET_NAME_MAX_LEN)
  })
})
