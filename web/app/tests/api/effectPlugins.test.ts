/** @fileoverview 特效插件线形转换与接口调用的单元测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import { TransportError, type RequestOptions } from '@/api/client'
import {
  MAX_EFFECT_PLUGIN_ZIP_BYTES,
  deleteEffectPlugin,
  deleteEffectPluginVersion,
  deprecateEffectPluginVersion,
  disableEffectPluginVersion,
  effectPluginProtectedFileBaseUrl,
  fetchEffectPluginProtectedImage,
  getEffectPlugin,
  importEffectPlugin,
  listEffectPluginReferences,
  listEffectPlugins,
  publishEffectPluginVersion,
  uploadEffectPluginThumbnail,
} from '@/api/effectPlugins'
import {
  toEffectPlugin,
  toEffectPluginDetail,
  toEffectPluginImportResult,
  toEffectPluginList,
  toEffectPluginManifest,
  toEffectPluginRef,
  toEffectPluginVersion,
} from '@/api/effectPluginsWire'
import { PLATFORM_BASE_URL } from '@/config/app'

// 示例插件版本响应数据
const SAMPLE_VERSION_WIRE = {
  id: 'v-1',
  plugin_id: 'p-1',
  version: '1.0.0',
  api_version: 1,
  runtime: 'shader',
  status: 'published',
  entry_file: 'shader.json',
  package_size_bytes: 2048,
  checksum: 'abc123',
  manifest: {
    apiVersion: 1,
    slug: 'industrial.tank-level',
    name: '液位着色器',
    version: '1.0.0',
    runtime: 'shader',
    category: 'fluid',
    entry: 'shader.json',
    description: '三维液位柱',
    author: 'dt-team',
    license: 'MIT',
    thumbnail: 'thumb.png',
    tags: ['液位', 123],
    capabilities: {
      supportsXray: true,
      modifiesModelMaterials: false,
      usesModelNodes: true,
    },
    preview: {
      stageGeometry: 'cylinder',
      stageSize: [2, 3, 2],
      camera: {
        position: [5, 4, 6],
        target: [0, 1, 0],
        fov: 45,
      },
    },
    variables: [
      {
        key: 'level',
        label: '液位',
        unit: '%',
        kind: 'number',
        defaultValue: 60,
        min: 0,
        max: 100,
        step: 5,
        description: '当前液位',
        options: [],
      },
      {
        key: 'mode',
        label: '',
        kind: 'enum',
        default_value: 'auto',
        options: [
          { value: 'auto', label: '自动' },
          { value: 'manual', label: '' },
          { value: '   ' },
          'invalid-opt',
        ],
      },
      {
        key: 'alarm',
        kind: 'boolean',
        defaultValue: true,
      },
      {
        key: 'fallbackVar',
        defaultValue: { unsupported: true },
        min: Number.NaN,
      },
      { key: '   ' },
      null,
    ],
    configSchema: {
      groups: [
        { key: 'visual', label: '视觉', description: '外观设置' },
        { key: 'advanced', label: '' },
        { key: '   ', label: '忽略空键' },
        'not-a-group',
      ],
      fields: [
        {
          key: 'color',
          label: '颜色',
          type: 'color',
          group: 'visual',
          default: '#00e5ff',
          help: '主色',
          unit: '',
        },
        {
          key: 'mode',
          label: '',
          type: 'select',
          group: 'visual',
          options: [{ value: 'a', label: 'A' }, { value: '' }],
          when: { field: 'color', op: 'neq', value: '#000', scope: 'root' },
        },
        {
          key: 'items',
          label: '子项',
          type: 'list',
          maxItems: 5,
          minPoints: 2,
          maxLength: 32,
          placeholder: '输入',
          when: { field: 'mode', op: 'in', value: ['a'], scope: 'self' },
          itemFields: [
            {
              key: 'sub',
              label: '子字段',
              type: 'unknown-type',
              when: { field: 'color', op: 'eq', value: '#00e5ff' },
            },
            { key: '' },
            null,
          ],
        },
        {
          key: 'badWhen',
          label: '无效条件',
          type: 'string',
          when: { field: '   ' },
        },
        { key: '   ' },
        123,
      ],
    },
    presets: [
      {
        key: 'high',
        label: '高液位',
        description: '90% 预设',
        config: { color: '#ff3355' },
        variableValues: { level: 90, bad: 'x', inf: Number.POSITIVE_INFINITY },
      },
      {
        key: 'minimal',
        label: '',
        config: 'not-obj',
        variableValues: 'not-obj',
      },
      { key: '' },
      null,
    ],
  },
  files: [
    {
      path: 'shader.json',
      size_bytes: 400,
      content_type: 'application/json',
      sha256: 'deadbeef',
    },
    { path: '', size_bytes: 10 },
    'invalid-file',
  ],
  release_notes: '初版',
  public_base_url: '/oss/effect-plugins/p-1/1.0.0',
  reference_count: 2,
  published_at: '2026-12-16T00:00:00Z',
  created_at: '2026-12-16T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
  created_by: 'admin',
}

// 示例插件响应数据
const SAMPLE_PLUGIN_WIRE = {
  id: 'p-1',
  slug: 'industrial.tank-level',
  name: '液位着色器',
  description: '三维液位柱',
  category: 'fluid',
  source: 'uploaded',
  runtime: 'shader',
  status: 'published',
  latest_version: '1.0.0',
  tags: ['液位', 42],
  thumbnail_url: '/oss/thumb.png',
  reference_count: 2,
  latest_manifest: SAMPLE_VERSION_WIRE.manifest,
  created_at: '2026-12-16T00:00:00Z',
  updated_at: '2026-12-16T00:00:00Z',
  created_by: 'admin',
}

/** 特效插件线形转换测试。 */
describe('effectPluginsWire', () => {
  /** 验证插件列表、详情、版本与导入回执的转换及无效项过滤。 */
  it('正确转换插件分页列表、详情、版本与导入回执并过滤无效项', () => {
    const list = toEffectPluginList({
      items: [SAMPLE_PLUGIN_WIRE],
      page: 2,
      size: 10,
      total: 1,
      esm_enabled: false,
    })
    expect(list.page).toBe(2)
    expect(list.size).toBe(10)
    expect(list.total).toBe(1)
    expect(list.esmEnabled).toBe(false)
    expect(list.items[0]?.tags).toEqual(['液位'])

    const detail = toEffectPluginDetail({
      ...SAMPLE_PLUGIN_WIRE,
      versions: [SAMPLE_VERSION_WIRE],
    })
    expect(detail.versions).toHaveLength(1)
    const ver = detail.versions[0]
    expect(ver).toBeDefined()
    expect(ver?.files).toHaveLength(1)
    expect(ver?.files[0]?.sha256).toBe('deadbeef')
    expect(ver?.publishedAt).toBe('2026-12-16T00:00:00Z')

    const imp = toEffectPluginImportResult({
      plugin: SAMPLE_PLUGIN_WIRE,
      version: SAMPLE_VERSION_WIRE,
      security_warnings: ['ESM 受控运行', 99],
    })
    expect(imp.securityWarnings).toEqual(['ESM 受控运行'])
  })

  /** 验证清单的能力、预览、变量、配置表单与预设解析。 */
  it('正确解析清单的能力、预览、变量、配置表单与预设并过滤无效项', () => {
    const manifest = toEffectPluginManifest(SAMPLE_VERSION_WIRE.manifest)
    expect(manifest.tags).toEqual(['液位'])
    expect(manifest.capabilities).toEqual({
      supportsXray: true,
      modifiesModelMaterials: false,
      usesModelNodes: true,
    })
    expect(manifest.preview).toEqual({
      stageGeometry: 'cylinder',
      stageSize: [2, 3, 2],
      camera: { position: [5, 4, 6], target: [0, 1, 0], fov: 45 },
    })

    const vars = manifest.variables ?? []
    expect(vars).toHaveLength(4)
    expect(vars[1]).toMatchObject({
      key: 'mode',
      label: 'mode',
      kind: 'enum',
      defaultValue: 'auto',
      options: [
        { value: 'auto', label: '自动' },
        { value: 'manual', label: 'manual' },
      ],
    })
    expect(vars[2]?.defaultValue).toBe(true)
    expect(vars[3]).toMatchObject({
      key: 'fallbackVar',
      defaultValue: 0,
      min: null,
    })

    const schema = manifest.configSchema
    expect(schema?.groups).toEqual([
      { key: 'visual', label: '视觉', description: '外观设置' },
      { key: 'advanced', label: 'advanced', description: '' },
    ])
    const fields = schema?.fields ?? []
    expect(fields).toHaveLength(4)
    expect(fields[1]?.when).toEqual({
      field: 'color',
      op: 'neq',
      value: '#000',
      scope: 'root',
    })
    expect(fields[2]?.itemFields).toHaveLength(1)
    expect(fields[2]?.itemFields?.[0]?.type).toBe('string')
    expect(fields[3]?.when).toBeNull()
    expect(manifest.presets).toEqual([
      {
        key: 'high',
        label: '高液位',
        description: '90% 预设',
        config: { color: '#ff3355' },
        variableValues: { level: 90 },
      },
      {
        key: 'minimal',
        label: 'minimal',
        description: '',
        config: {},
        variableValues: {},
      },
    ])
  })

  /** 验证缺省或异常字段回退到默认取值。 */
  it('枚举、集合与数值缺省或类型异常时回退到安全默认值', () => {
    expect(toEffectPluginManifest(null)).toEqual({})
    const fallbackManifest = toEffectPluginManifest({
      category: 'nonexistent',
      runtime: 'nonexistent',
      capabilities: 'invalid',
      preview: {
        stageGeometry: 'invalid',
        stageSize: [1, 'bad'],
        camera: { position: [1, 'bad', Number.NaN], target: 'bad', fov: 'bad' },
      },
      configSchema: 'invalid',
      tags: 'not-array',
      variables: 'not-array',
      presets: 'not-array',
    })
    expect(fallbackManifest.category).toBe('custom')
    expect(fallbackManifest.runtime).toBe('declarative')
    expect(fallbackManifest.capabilities).toEqual({})
    expect(fallbackManifest.preview).toEqual({
      stageGeometry: 'box',
      stageSize: [2.4, 2.0, 2.0],
      camera: {
        position: [1, 3.2, 5.2],
        target: [0, 1.2, 0],
        fov: 42,
      },
    })
    expect(fallbackManifest.configSchema).toEqual({ groups: [], fields: [] })

    const noCameraManifest = toEffectPluginManifest({
      preview: { stageGeometry: 'sphere' },
      configSchema: { groups: 'bad', fields: 'bad' },
    })
    expect(noCameraManifest.preview?.camera).toBeUndefined()
    expect(noCameraManifest.preview?.stageGeometry).toBe('sphere')

    const fallbackPlugin = toEffectPlugin({
      category: 'unknown',
      source: 'unknown',
      runtime: 'unknown',
      status: 'unknown',
      tags: 'bad',
      reference_count: Number.POSITIVE_INFINITY,
    })
    expect(fallbackPlugin.category).toBe('custom')
    expect(fallbackPlugin.source).toBe('uploaded')
    expect(fallbackPlugin.runtime).toBe('declarative')
    expect(fallbackPlugin.status).toBe('draft')
    expect(fallbackPlugin.tags).toEqual([])
    expect(fallbackPlugin.referenceCount).toBe(0)

    const fallbackVersion = toEffectPluginVersion({
      files: 'bad',
      published_at: 123,
    })
    expect(fallbackVersion.files).toEqual([])
    expect(fallbackVersion.publishedAt).toBeNull()

    const fallbackDetail = toEffectPluginDetail({
      ...SAMPLE_PLUGIN_WIRE,
      versions: 'bad',
    })
    expect(fallbackDetail.versions).toEqual([])

    const fallbackList = toEffectPluginList({
      items: 'bad',
    })
    expect(fallbackList).toEqual({
      items: [],
      page: 1,
      size: 20,
      total: 0,
      esmEnabled: true,
    })

    const fallbackImport = toEffectPluginImportResult({
      plugin: SAMPLE_PLUGIN_WIRE,
      version: SAMPLE_VERSION_WIRE,
      security_warnings: 'bad',
    })
    expect(fallbackImport.securityWarnings).toEqual([])
  })

  /** 验证顶层非对象输入触发传输异常。 */
  it('顶层非对象线形抛出 TransportError', () => {
    expect(() => toEffectPluginVersion(null)).toThrow(TransportError)
    expect(() => toEffectPlugin([])).toThrow(TransportError)
    expect(() => toEffectPluginDetail('bad')).toThrow(TransportError)
    expect(() => toEffectPluginList(42)).toThrow(TransportError)
    expect(() => toEffectPluginImportResult(undefined)).toThrow(TransportError)
    expect(() => toEffectPluginRef(null)).toThrow(TransportError)
  })

  /** 验证插件引用摘要的字段转换与缺省填充。 */
  it('正确转换插件引用摘要并处理缺省字段', () => {
    expect(
      toEffectPluginRef({
        asset_id: 'a-1',
        asset_name: '冷机.glb',
        effect_id: 'e-1',
        effect_name: '流线',
      }),
    ).toEqual({
      assetId: 'a-1',
      assetName: '冷机.glb',
      effectId: 'e-1',
      effectName: '流线',
    })
    expect(toEffectPluginRef({})).toEqual({
      assetId: '',
      assetName: '',
      effectId: '',
      effectName: '',
    })
  })
})

/** 特效插件接口客户端测试。 */
describe('effectPlugins API 客户端', () => {
  let requestDataSpy: ReturnType<typeof vi.fn<typeof client.requestData>>
  let requestSpy: ReturnType<typeof vi.fn<typeof client.request>>

  beforeEach(() => {
    requestDataSpy = vi.fn<typeof client.requestData>()
    requestSpy = vi.fn<typeof client.request>().mockResolvedValue(null)
    vi.spyOn(client, 'requestData').mockImplementation(requestDataSpy)
    vi.spyOn(client, 'request').mockImplementation(requestSpy)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  /**
   * 读取最近一次请求调用的路径与选项。
   * @param spy 需要检查的请求替身
   */
  function lastArgs(
    spy:
      | ReturnType<typeof vi.fn<typeof client.requestData>>
      | ReturnType<typeof vi.fn<typeof client.request>>,
  ): readonly [string, RequestOptions] {
    const call = spy.mock.calls.at(-1)
    expect(call).toBeDefined()
    return [call?.[0] ?? '', call?.[1] ?? {}]
  }

  /** 验证插件列表查询的平台前缀、参数处理与取消信号透传。 */
  it('列表查询正确拼接平台前缀、裁剪关键词并透传 AbortSignal', async () => {
    requestDataSpy.mockResolvedValue({
      items: [SAMPLE_PLUGIN_WIRE],
      page: 1,
      size: 20,
      total: 1,
      esm_enabled: true,
    })

    const resDefault = await listEffectPlugins()
    expect(resDefault.items).toHaveLength(1)
    const [defaultPath, defaultOpts] = lastArgs(requestDataSpy)
    expect(defaultPath).toBe('/effect-plugins')
    expect(defaultOpts.baseUrl).toBe(PLATFORM_BASE_URL)
    expect(defaultOpts.signal).toBeUndefined()

    const controller = new AbortController()
    await listEffectPlugins(
      {
        q: '  液位  ',
        category: 'fluid',
        runtime: 'shader',
        source: 'uploaded',
        status: 'published',
        page: 2,
        size: 50,
      },
      controller.signal,
    )
    const [, fullOpts] = lastArgs(requestDataSpy)
    expect(fullOpts.query).toEqual({
      q: '液位',
      category: 'fluid',
      runtime: 'shader',
      source: 'uploaded',
      status: 'published',
      page: 2,
      size: 50,
    })
    expect(fullOpts.signal).toBe(controller.signal)

    await listEffectPlugins({ q: '   ' })
    expect(lastArgs(requestDataSpy)[1].query?.q).toBeUndefined()
  })

  /** 验证插件详情读取支持透传或省略取消信号。 */
  it('读取详情支持透传或省略 AbortSignal', async () => {
    requestDataSpy.mockResolvedValue({
      ...SAMPLE_PLUGIN_WIRE,
      versions: [SAMPLE_VERSION_WIRE],
    })

    const detail = await getEffectPlugin('p-1')
    expect(detail.id).toBe('p-1')
    expect(lastArgs(requestDataSpy)[0]).toBe('/effect-plugins/p-1')
    expect(lastArgs(requestDataSpy)[1].signal).toBeUndefined()

    const controller = new AbortController()
    await getEffectPlugin('p-1', controller.signal)
    expect(lastArgs(requestDataSpy)[1].signal).toBe(controller.signal)
  })

  /** 验证插件包导入的文件校验与上传请求。 */
  it('导入插件包校验空文件与 5 MiB 上限，并分块 Base64 编码上传', async () => {
    await expect(
      importEffectPlugin(new File([], 'empty.dtefx.zip')),
    ).rejects.toThrow('插件包文件为空')

    const oversized = new File(
      [new Uint8Array(MAX_EFFECT_PLUGIN_ZIP_BYTES + 1)],
      'too-big.dtefx.zip',
    )
    await expect(importEffectPlugin(oversized)).rejects.toThrow(
      '插件包体积超过 5 MiB 上限',
    )

    requestDataSpy.mockResolvedValue({
      plugin: SAMPLE_PLUGIN_WIRE,
      version: SAMPLE_VERSION_WIRE,
      security_warnings: [],
    })

    const payloadBytes = new Uint8Array(40_000)
    payloadBytes.fill(65)
    const unnamedFile = new File([payloadBytes], '', {
      type: 'application/zip',
    })
    const res1 = await importEffectPlugin(unnamedFile)
    expect(res1.plugin.id).toBe('p-1')
    const [impPath, impOpts] = lastArgs(requestDataSpy)
    expect(impPath).toBe('/effect-plugins:import')
    expect(impOpts.method).toBe('POST')
    expect(impOpts.baseUrl).toBe(PLATFORM_BASE_URL)
    expect(impOpts.body).toMatchObject({
      filename: 'plugin.dtefx.zip',
      auto_publish: false,
      release_notes: '',
    })

    const namedFile = new File(['PK\x03\x04'], 'tank.dtefx.zip')
    await importEffectPlugin(namedFile, {
      autoPublish: true,
      releaseNotes: '  首发版本  ',
    })
    expect(lastArgs(requestDataSpy)[1].body).toMatchObject({
      filename: 'tank.dtefx.zip',
      auto_publish: true,
      release_notes: '首发版本',
    })
  })

  /** 验证版本发布、弃用、停用与删除的请求路径和编码。 */
  it('版本发布、弃用、停用与删除端点正确编码版本号并落在平台前缀', async () => {
    requestDataSpy.mockResolvedValue(SAMPLE_VERSION_WIRE)

    const pub = await publishEffectPluginVersion('p-1', '1.0.0+rc.1')
    expect(pub.version).toBe('1.0.0')
    expect(lastArgs(requestDataSpy)).toEqual([
      '/effect-plugins/p-1/versions/1.0.0%2Brc.1:publish',
      { method: 'POST', baseUrl: PLATFORM_BASE_URL },
    ])

    await deprecateEffectPluginVersion('p-1', '1.0.0+rc.1')
    expect(lastArgs(requestDataSpy)).toEqual([
      '/effect-plugins/p-1/versions/1.0.0%2Brc.1:deprecate',
      { method: 'POST', baseUrl: PLATFORM_BASE_URL },
    ])

    await disableEffectPluginVersion('p-1', '1.0.0+rc.1')
    expect(lastArgs(requestDataSpy)).toEqual([
      '/effect-plugins/p-1/versions/1.0.0%2Brc.1:disable',
      { method: 'POST', baseUrl: PLATFORM_BASE_URL },
    ])

    await deleteEffectPluginVersion('p-1', '1.0.0+rc.1')
    expect(lastArgs(requestSpy)).toEqual([
      '/effect-plugins/p-1/versions/1.0.0%2Brc.1',
      { method: 'DELETE', baseUrl: PLATFORM_BASE_URL },
    ])

    await deleteEffectPlugin('p-1')
    expect(lastArgs(requestSpy)).toEqual([
      '/effect-plugins/p-1',
      { method: 'DELETE', baseUrl: PLATFORM_BASE_URL },
    ])
  })

  /** 验证受保护文件基础地址生成与版本号编码。 */
  it('生成草稿试演的受保护文件前缀地址并编码版本号', () => {
    expect(effectPluginProtectedFileBaseUrl('pid-1', '1.0.0+rc.1')).toContain(
      '/effect-plugins/pid-1/versions/1.0.0%2Brc.1/files/',
    )
  })

  /** 验证插件引用查询与封面上传的请求参数和响应校验。 */
  it('查询插件引用列表与上传封面图端点正确编码并校验响应形状', async () => {
    requestDataSpy.mockResolvedValue([
      {
        asset_id: 'a-1',
        asset_name: '冷却塔.glb',
        effect_id: 'e-1',
        effect_name: '散热羽流',
      },
    ])
    const controller = new AbortController()
    const refs = await listEffectPluginReferences('p/1', controller.signal)
    expect(refs).toEqual([
      {
        assetId: 'a-1',
        assetName: '冷却塔.glb',
        effectId: 'e-1',
        effectName: '散热羽流',
      },
    ])
    expect(lastArgs(requestDataSpy)).toEqual([
      '/effect-plugins/p%2F1/references',
      { baseUrl: PLATFORM_BASE_URL, signal: controller.signal },
    ])

    requestDataSpy.mockResolvedValue({ not: 'an-array' })
    await expect(listEffectPluginReferences('p-1')).rejects.toThrow(
      TransportError,
    )

    requestDataSpy.mockResolvedValue({
      ...SAMPLE_PLUGIN_WIRE,
      thumbnail_url: '/oss/effect-plugins/p-1/cover.webp',
    })
    const updated = await uploadEffectPluginThumbnail(
      'p/1',
      'data:image/webp;base64,UklGRh4AAABXRUJQ',
    )
    expect(updated.thumbnailUrl).toBe('/oss/effect-plugins/p-1/cover.webp')
    expect(lastArgs(requestDataSpy)).toEqual([
      '/effect-plugins/p%2F1:thumbnail',
      {
        method: 'POST',
        baseUrl: PLATFORM_BASE_URL,
        body: { data_url: 'data:image/webp;base64,UklGRh4AAABXRUJQ' },
      },
    ])
  })

  /** 验证受保护插件图片读取与取消处理。 */
  it('通过 requestBytes 读取受保护插件图片并生成 object URL', async () => {
    const blob = new Blob([new Uint8Array([137, 80, 78, 71])], {
      type: 'image/png',
    })
    const requestBytesSpy = vi
      .spyOn(client, 'requestBytes')
      .mockResolvedValue(blob)
    const createUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:mock-cover-url')

    const controller = new AbortController()
    const url1 = await fetchEffectPluginProtectedImage(
      `${PLATFORM_BASE_URL}/effect-plugins/p-1/versions/1.0.0/files/cover.png`,
      controller.signal,
    )
    expect(url1).toBe('blob:mock-cover-url')
    expect(requestBytesSpy).toHaveBeenLastCalledWith(
      '/effect-plugins/p-1/versions/1.0.0/files/cover.png',
      { baseUrl: PLATFORM_BASE_URL, signal: controller.signal },
    )

    const url2 = await fetchEffectPluginProtectedImage(
      '/effect-plugins/p-1/versions/1.0.0/files/cover.png',
    )
    expect(url2).toBe('blob:mock-cover-url')
    expect(requestBytesSpy).toHaveBeenLastCalledWith(
      '/effect-plugins/p-1/versions/1.0.0/files/cover.png',
      { baseUrl: PLATFORM_BASE_URL },
    )

    await fetchEffectPluginProtectedImage('https://example.com/other.png')
    expect(requestBytesSpy).toHaveBeenLastCalledWith(
      'https://example.com/other.png',
      { baseUrl: '' },
    )

    controller.abort()
    await expect(
      fetchEffectPluginProtectedImage(
        `${PLATFORM_BASE_URL}/effect-plugins/p-1/versions/1.0.0/files/cover.png`,
        controller.signal,
      ),
    ).rejects.toThrow('请求已取消')
    expect(createUrlSpy).toHaveBeenCalledTimes(3)
  })
})
