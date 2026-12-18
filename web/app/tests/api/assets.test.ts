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
import { toModelEffect } from '@/api/assetsWire'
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
    expect(lastCall(requestData)[1].timeoutMs).toBe(140_000)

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
      timeoutMs: 140_000,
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

const EFFECT_WIRE = {
  id: 'e1',
  asset_id: 'a1',
  name: 'AHU 特效',
  description: '',
  schema_version: 1,
  size_bytes: 120,
  checksum: 'c1',
  manifest: {},
  created_at: '2026-12-15T00:00:00Z',
  updated_at: '2026-12-15T00:00:00Z',
  created_by: 'admin',
}

describe('模型特效接口路径与前缀', () => {
  it('列、传、改、删全部打在 platform 前缀的 /assets/{id}/effects 上', async () => {
    const controller = new AbortController()
    requestData.mockResolvedValueOnce([EFFECT_WIRE])
    const list = await assets.listModelEffects('a1', controller.signal)
    expect(list).toHaveLength(1)
    expect(lastCall(requestData)).toEqual([
      '/assets/a1/effects',
      { baseUrl: PLATFORM_PREFIX, signal: controller.signal },
    ])

    requestData.mockResolvedValueOnce([EFFECT_WIRE])
    await assets.listModelEffects('a1')
    expect(lastCall(requestData)).toEqual([
      '/assets/a1/effects',
      { baseUrl: PLATFORM_PREFIX },
    ])

    requestData.mockResolvedValueOnce(EFFECT_WIRE)
    await assets.createModelEffect('a1', {
      name: 'AHU 特效',
      definition: { schemaVersion: 1 },
    })
    expect(lastCall(requestData)).toEqual([
      '/assets/a1/effects',
      {
        baseUrl: PLATFORM_PREFIX,
        method: 'POST',
        body: { name: 'AHU 特效', definition: { schemaVersion: 1 } },
      },
    ])

    requestData.mockResolvedValueOnce(EFFECT_WIRE)
    await assets.updateModelEffect('a1', 'e1', { name: '新名' })
    expect(lastCall(requestData)).toEqual([
      '/assets/a1/effects/e1',
      {
        baseUrl: PLATFORM_PREFIX,
        method: 'PATCH',
        body: { name: '新名' },
      },
    ])

    await assets.deleteModelEffect('a1', 'e1')
    expect(lastCall(request)).toEqual([
      '/assets/a1/effects/e1',
      { baseUrl: PLATFORM_PREFIX, method: 'DELETE' },
    ])
  })

  it('toModelEffect 对枚举、图层、视点、工况与非法清单安全窄化', () => {
    expect(() => toModelEffect(null)).toThrow(/模型特效数据格式不对/)
    const empty = toModelEffect({
      id: 'e0',
      asset_id: 'a0',
      name: '空清单',
      description: '',
      schema_version: 0,
      size_bytes: 1,
      checksum: '',
      created_at: '',
      updated_at: '',
      created_by: '',
      manifest: null,
    })
    expect(empty.schemaVersion).toBe(1)
    expect(empty.manifest.variables).toEqual([])

    const full = toModelEffect({
      ...EFFECT_WIRE,
      manifest: {
        variables: [
          null,
          { key: '' },
          {
            key: 'modeEnum',
            kind: 'enum',
            default_value: 'auto',
            options: [null, { value: '' }, { value: 'auto' }],
          },
          { key: 'flag', kind: 'boolean', default_value: null },
        ],
        themes: [null, { key: '' }, { key: 't1' }],
        layers: [
          null,
          { key: '' },
          { key: 'l1', kind: 'thermal' },
          { key: 'l2', kind: 'mechanics' },
          { key: 'l3', kind: 'holoFloor' },
          { key: 'l4', kind: 'airflow' },
        ],
        camera_presets: [
          null,
          { key: '' },
          { key: 'c1', fov: 0, position: [1, 2, 3], target: [4, 5, 6] },
        ],
        scenarios: [
          null,
          { key: '' },
          { key: 's1', preset_values: { ok: 1, bad: 'x' } },
        ],
      },
    })
    expect(full.manifest.variables.map((v) => v.key)).toEqual([
      'modeEnum',
      'flag',
    ])
    expect(full.manifest.layers.map((l) => l.kind)).toEqual([
      'thermal',
      'mechanics',
      'holoFloor',
      'airflow',
    ])
    expect(full.manifest.cameraPresets[0]?.fov).toBe(42)
    expect(full.manifest.cameraPresets[0]?.position).toEqual([1, 2, 3])
    expect(full.manifest.cameraPresets[0]?.target).toEqual([4, 5, 6])
    expect(full.manifest.scenarios[0]?.presetValues).toEqual({ ok: 1 })
  })
})

describe('parseModelEffectFile', () => {
  it('拒绝空文件、超大文件、非法 JSON、非对象根节点与不支持版本', async () => {
    await expect(
      assets.parseModelEffectFile(new File([], 'empty.effect.json')),
    ).rejects.toThrow(/特效文件为空/)

    const huge = new File(
      [new Uint8Array(assets.MAX_MODEL_EFFECT_BYTES + 1)],
      'huge.effect.json',
    )
    await expect(assets.parseModelEffectFile(huge)).rejects.toThrow(
      /超出 2 MiB 上限/,
    )

    await expect(
      assets.parseModelEffectFile(new File(['{bad'], 'broken.json')),
    ).rejects.toThrow(/无法解析 JSON/)

    await expect(
      assets.parseModelEffectFile(new File(['[]'], 'arr.json')),
    ).rejects.toThrow(/根节点必须是 JSON 对象/)

    await expect(
      assets.parseModelEffectFile(
        new File([JSON.stringify({ schemaVersion: 2 })], 'v2.json'),
      ),
    ).resolves.toMatchObject({ name: 'v2', definition: { schemaVersion: 2 } })

    await expect(
      assets.parseModelEffectFile(
        new File([JSON.stringify({ schemaVersion: 99 })], 'v99.json'),
      ),
    ).rejects.toThrow(/schemaVersion/)
  })

  it('正常提取名称与描述，并在缺省名称时退回到去扩展文件名或默认名', async () => {
    const named = new File(
      [
        JSON.stringify({
          schemaVersion: 1,
          name: '  测试特效  ',
          description: ' 说明 ',
        }),
      ],
      'ignored.effect.json',
    )
    await expect(assets.parseModelEffectFile(named)).resolves.toEqual({
      name: '测试特效',
      description: '说明',
      definition: {
        schemaVersion: 1,
        name: '  测试特效  ',
        description: ' 说明 ',
      },
    })

    const fromFile = new File(
      [JSON.stringify({ schemaVersion: 1 })],
      '  ahu-1.effect.json',
    )
    await expect(assets.parseModelEffectFile(fromFile)).resolves.toEqual({
      name: 'ahu-1',
      description: '',
      definition: { schemaVersion: 1 },
    })

    const fallback = new File([JSON.stringify({ schemaVersion: 1 })], '.json')
    await expect(assets.parseModelEffectFile(fallback)).resolves.toEqual({
      name: '模型特效',
      description: '',
      definition: { schemaVersion: 1 },
    })
  })

  it('读取模型特效完整定义正文走 platform 前缀并校验返回为对象', async () => {
    const controller = new AbortController()
    requestData.mockResolvedValueOnce({ schemaVersion: 2, plugins: [] })
    await expect(
      assets.getModelEffectDefinition('a1', 'e1', controller.signal),
    ).resolves.toEqual({ schemaVersion: 2, plugins: [] })
    const [path, opts] = lastCall(requestData)
    expect(path).toBe('/assets/a1/effects/e1/definition')
    expect(opts.baseUrl).toBe(PLATFORM_PREFIX)
    expect(opts.signal).toBe(controller.signal)

    requestData.mockResolvedValueOnce('not-an-object')
    await expect(assets.getModelEffectDefinition('a1', 'e1')).rejects.toThrow(
      /格式异常/,
    )
  })
})
