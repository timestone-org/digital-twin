/** @fileoverview 验证素材与模型特效接口的路径前缀、查询参数、上传替换流程及解析校验。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as assets from '@/api/assets'
import {
  toModelEffect,
  type AssetWire,
  type ModelEffectWire,
} from '@/api/assetsWire'
import * as client from '@/api/client'
import * as upload from '@/api/upload'

const PLATFORM_PREFIX = '/api/v1/platform' // 平台服务接口前缀

let requestData: ReturnType<typeof vi.fn<typeof client.requestData>>
let request: ReturnType<typeof vi.fn<typeof client.request>>

// 测试用素材线形响应样例
const ASSET_WIRE: AssetWire = {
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

/**
 * 获取指定模拟函数的最近一次调用路径与选项。
 * @param spy 模拟请求函数
 */
function lastCall(
  spy: ReturnType<typeof vi.fn>,
): [string, Record<string, unknown>] {
  const args = spy.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 素材接口路径与前缀契约。 */
describe('素材面的前缀', () => {
  /** 验证素材列表请求使用平台服务前缀。 */
  it('列素材打在 platform 前缀的 /assets 上', async () => {
    await assets.listAssets()
    const [path, options] = lastCall(requestData)

    expect(path).toBe('/assets')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
  })

  /** 验证素材类型目录、详情、凭证、确认与删除均使用平台前缀。 */
  it('类型目录、详情、直传凭证、确认、删除也都在 platform 前缀上', async () => {
    requestData.mockResolvedValue([])
    await assets.listAssetKinds()
    expect(lastCall(requestData)[0]).toBe('/assets/kinds')

    requestData.mockResolvedValue(ASSET_WIRE)
    const controller = new AbortController()
    await assets.getAsset('a1', controller.signal)
    expect(lastCall(requestData)[0]).toBe('/assets/a1')
    expect(lastCall(requestData)[1].signal).toBe(controller.signal)

    await assets.getAsset('a1')
    expect(lastCall(requestData)[0]).toBe('/assets/a1')

    requestData.mockResolvedValue({ ...ASSET_WIRE, kind: 'model' })
    await assets.recompressAsset('a1')
    expect(lastCall(requestData)[0]).toBe('/assets/a1:recompress')
    expect(lastCall(requestData)[1].method).toBe('POST')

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

    const bases = [...requestData.mock.calls, ...request.mock.calls].map(
      (args) => (args[1] as { baseUrl?: string } | undefined)?.baseUrl,
    )
    expect(bases.every((base) => base === PLATFORM_PREFIX)).toBe(true)
  })

  /** 验证分页与关键词通过查询参数对象传递。 */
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

  /** 验证空搜索关键词会被归一化为未定义。 */
  it('空关键词收成 undefined，不发一个 `q=` 出去', async () => {
    await assets.listAssets('image', { q: '' })

    expect(lastCall(requestData)[1].query).toEqual({
      kind: 'image',
      q: undefined,
      limit: undefined,
      offset: undefined,
    })
  })

  /** 验证缺省筛选与分页参数保持未定义。 */
  it('不给类型与分页时不下发一串 undefined', async () => {
    await assets.listAssets()

    expect(lastCall(requestData)[1].query).toEqual({
      kind: undefined,
      q: undefined,
      limit: undefined,
      offset: undefined,
    })
  })

  /** 验证重命名素材使用 PATCH 方法并指向目标素材。 */
  it('改名走 PATCH，打在这个素材自己的路径上', async () => {
    requestData.mockResolvedValue(ASSET_WIRE)

    await assets.renameAsset('a1', '新名')

    const [path, options] = lastCall(requestData)
    expect(path).toBe('/assets/a1')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ name: '新名' })
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
  })

  /** 验证删除素材使用 DELETE 方法。 */
  it('删除用 DELETE，且走不要求 data 的那条', async () => {
    await assets.deleteAsset('a1')

    expect(lastCall(request)[1].method).toBe('DELETE')
  })
})

/** 验证新建上传先完成文件传输再进入确认阶段。 */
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

/** 验证替换文件保留原素材标识与名称且不提交新文件名。 */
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

/** 验证文件直传失败时不发起替换确认请求。 */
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

/** 验证替换上传透传取消信号并在直传结束后已取消时不调用替换确认接口。 */
it('替换上传透传取消信号至签发与替换请求，直传完成后若已中止则跳过替换确认', async () => {
  requestData.mockResolvedValue({ ...ASSET_WIRE, kind: 'model', variants: [] })
  const original = await assets.getAsset('a1')
  requestData.mockReset()

  const activeController = new AbortController()
  requestData.mockResolvedValueOnce({
    asset_id: 'upload1',
    url: '/oss/',
    fields: {},
    expires_seconds: 900,
  })
  requestData.mockResolvedValueOnce({
    ...ASSET_WIRE,
    kind: 'model',
    checksum: 'new',
    variants: [],
  })
  vi.spyOn(upload, 'postUploadForm').mockResolvedValueOnce()
  await assets.replaceAssetFile(original, new File(['new'], 'next.glb'), {
    signal: activeController.signal,
  })
  expect(requestData.mock.calls[0]?.[1]?.signal).toBe(activeController.signal)
  expect(requestData.mock.calls[1]?.[1]?.signal).toBe(activeController.signal)

  requestData.mockReset()
  const abortedController = new AbortController()
  requestData.mockResolvedValueOnce({
    asset_id: 'upload2',
    url: '/oss/',
    fields: {},
    expires_seconds: 900,
  })
  vi.spyOn(upload, 'postUploadForm').mockImplementationOnce(() => {
    abortedController.abort()
    return Promise.resolve()
  })
  await expect(
    assets.replaceAssetFile(original, new File(['new'], 'next.glb'), {
      signal: abortedController.signal,
    }),
  ).rejects.toMatchObject({ name: 'AbortError', message: '上传已取消' })
  expect(requestData).toHaveBeenCalledTimes(1)
})

/** 素材名称长度裁剪逻辑。 */
describe('clampAssetName', () => {
  /** 验证未超长名称原样保留。 */
  it('不超过上限原样返回', () => {
    expect(assets.clampAssetName('泵.png')).toBe('泵.png')
  })

  /** 验证超长名称裁剪至上限并保留扩展名。 */
  it('超长时截到上限并保住扩展名', () => {
    const long = `audit-${'L'.repeat(130)}.png`
    const clamped = assets.clampAssetName(long)
    expect(Array.from(clamped)).toHaveLength(assets.ASSET_NAME_MAX_LEN)
    expect(clamped.endsWith('.png')).toBe(true)
  })

  /** 验证名称长度按 Unicode 字符数而非编码单元计算。 */
  it('按字符而不是 UTF-16 单元数', () => {
    const clamped = assets.clampAssetName(`${'😀'.repeat(200)}.svg`)
    expect(Array.from(clamped)).toHaveLength(assets.ASSET_NAME_MAX_LEN)
  })
})

// 测试用模型特效线形响应样例
const EFFECT_WIRE: ModelEffectWire = {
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

/** 模型特效接口路径、前缀与响应解析契约。 */
describe('模型特效接口路径与前缀', () => {
  /** 验证模型特效增删改查均使用平台前缀及对应路径。 */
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

  /** 验证模型特效响应解析对清单字段与 v2 图层标识进行映射归一化。 */
  it('toModelEffect 正确映射枚举、图层、视点、工况与空清单默认值', () => {
    const empty = toModelEffect({
      ...EFFECT_WIRE,
      id: 'e0',
      asset_id: 'a0',
      name: '空清单',
      manifest: {},
    })
    expect(empty.schemaVersion).toBe(1)
    expect(empty.manifest.variables).toEqual([])
    expect(empty.manifest.hasXray).toBe(false)

    const full = toModelEffect({
      ...EFFECT_WIRE,
      manifest: {
        variables: [
          {
            key: 'modeEnum',
            label: '模式',
            unit: '',
            kind: 'enum',
            default_value: 'auto',
            options: [{ value: 'auto', label: '自动' }],
          },
          {
            key: 'flag',
            label: '开关',
            unit: '',
            kind: 'boolean',
            default_value: false,
          },
        ],
        themes: [{ key: 't1', label: '赛博', swatch: '#00d2ff' }],
        layers: [
          { key: 'l1', label: '热场', kind: 'thermal', default_enabled: true },
          {
            key: 'l2',
            label: '机械',
            kind: 'builtin.mechanics',
            default_enabled: true,
          },
          {
            key: 'l3',
            label: '地板',
            kind: 'builtin.holo-floor',
            default_enabled: false,
          },
          {
            key: 'l4',
            label: '流场',
            kind: 'vendor.custom-plume',
            default_enabled: true,
          },
        ],
        camera_presets: [
          {
            key: 'c1',
            label: '主视角',
            fov: 42,
            position: [1, 2, 3],
            target: [4, 5, 6],
          },
        ],
        scenarios: [
          {
            key: 's1',
            label: '默认',
            color: '#00e5ff',
            preset_values: { ok: 1 },
          },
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

/** 模型特效文件解析与定义读取。 */
describe('parseModelEffectFile', () => {
  /** 验证解析器拒绝空文件、超限、无效内容、非对象根节点及不支持版本。 */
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

  /** 验证解析器提取名称与描述并在缺失时回退至文件名或默认名。 */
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

  /** 验证读取特效定义接口使用平台前缀并校验对象响应格式。 */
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
