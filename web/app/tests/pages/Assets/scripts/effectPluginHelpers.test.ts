/**
 * @fileoverview 特效插件表单默认值、条件显隐、v2 多插件组合编排与目录状态 composable 单元测试。
 */
import type {
  EffectPlugin,
  EffectPluginConfigField,
  EffectPluginList,
  EffectPluginVersion,
  ModelEffectVariable,
} from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

import type * as EffectPluginsApi from '@/api/effectPlugins'
import {
  buildDefaultListItem,
  buildDefaultPluginConfig,
  buildDefaultPluginVars,
  buildPluginInstanceSpec,
  buildV2DefinitionFromPlugin,
  cloneConfigValue,
  defaultValueForField,
  isFieldVisible,
} from '@/pages/Assets/scripts/effectPluginHelpers'
import {
  buildV2Definition,
  collectVariablesForSlots,
  createPluginSlot,
  defaultCoordTransform,
  parseV2Draft,
} from '@/pages/Assets/scripts/modelEffectComposer'
import {
  useEffectPluginCatalog,
  type EffectPluginCatalogState,
} from '@/pages/Assets/scripts/useEffectPluginCatalog'

const apiMocks = vi.hoisted(() => ({
  listEffectPlugins: vi.fn<typeof EffectPluginsApi.listEffectPlugins>(),
}))

vi.mock('@/api/effectPlugins', async (importOriginal) => {
  const actual = await importOriginal<typeof EffectPluginsApi>()
  return {
    ...actual,
    listEffectPlugins: apiMocks.listEffectPlugins,
  }
})

/**
 * 构造测试用特效插件变量定义。
 * @param overrides 需要覆盖的变量字段
 */
function makeVariable(
  overrides: Partial<ModelEffectVariable> = {},
): ModelEffectVariable {
  return {
    key: 'level',
    label: '液位',
    unit: '%',
    kind: 'number',
    defaultValue: 50,
    min: 0,
    max: 100,
    step: 1,
    description: '储罐液位',
    options: [],
    ...overrides,
  }
}

/**
 * 构造测试用特效插件定义。
 * @param overrides 需要覆盖的插件字段
 */
function makePlugin(overrides: Partial<EffectPlugin> = {}): EffectPlugin {
  return {
    id: '0192f0aa-0000-7000-8000-000000000001',
    slug: 'industrial.tank-liquid-level',
    name: '储罐液位特效',
    description: '液位柱',
    category: 'fluid',
    source: 'uploaded',
    runtime: 'shader',
    status: 'published',
    latestVersion: '1.0.0',
    tags: [],
    thumbnailUrl: '',
    referenceCount: 0,
    latestManifest: {
      entry: 'shader.json',
      variables: [makeVariable()],
      configSchema: {
        groups: [],
        fields: [
          { key: 'color', label: '颜色', type: 'color', default: '#00e5ff' },
        ],
      },
    },
    createdAt: '',
    updatedAt: '',
    createdBy: 'admin',
    ...overrides,
  }
}

/**
 * 构造测试用特效插件版本对象。
 * @param overrides 需要覆盖的版本字段
 */
function makeVersion(
  overrides: Partial<EffectPluginVersion> = {},
): EffectPluginVersion {
  return {
    id: 'ver-1',
    pluginId: '0192f0aa-0000-7000-8000-000000000001',
    version: '1.0.0',
    apiVersion: 1,
    runtime: 'shader',
    status: 'published',
    entryFile: 'shader.json',
    packageSizeBytes: 1024,
    checksum: 'sha-1',
    manifest: {
      entry: 'shader.json',
      variables: [
        makeVariable({
          options: [{ value: 'low', label: '低' }],
        }),
        makeVariable({
          key: 'flag',
          label: '开关',
          unit: '',
          kind: 'boolean',
          defaultValue: false,
          min: null,
          max: null,
          step: null,
          description: '',
          options: [],
        }),
      ],
    },
    files: [
      {
        path: 'shader.json',
        sizeBytes: 512,
        contentType: 'application/json',
        sha256: 'deadbeef',
      },
    ],
    releaseNotes: '初始版本',
    publicBaseUrl: '/oss/effect-plugins/p-1/1.0.0',
    referenceCount: 0,
    publishedAt: '2026-12-16T00:00:00Z',
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

afterEach(() => {
  vi.clearAllMocks()
})

/** 验证特效插件辅助函数的默认值、显隐条件与打包契约。 */
describe('effectPluginHelpers', () => {
  /** 验证配置值深拷贝及未定义值原样保留。 */
  it('深度拷贝配置值并在 undefined 时保持 undefined', () => {
    expect(cloneConfigValue(undefined)).toBeUndefined()
    const nested = { a: [1, 2], b: { c: 'x' } }
    const cloned = cloneConfigValue(nested)
    expect(cloned).toEqual(nested)
    expect(cloned).not.toBe(nested)
  })

  /** 验证各字段类型的缺省值、列表项构造与空清单兜底。 */
  it('覆盖全部字段类型的缺省值工厂、列表条目构造与空清单兜底', () => {
    const fields: EffectPluginConfigField[] = [
      { key: 'numMin', label: '下限数', type: 'number', min: 10 },
      { key: 'numZero', label: '零数', type: 'number' },
      { key: 'flag', label: '布尔', type: 'boolean' },
      { key: 'tint', label: '色值', type: 'color' },
      { key: 'pos', label: '向量', type: 'vec3' },
      { key: 'curve', label: '路径', type: 'path3d' },
      { key: 'box', label: '包围盒', type: 'bbox3d' },
      { key: 'nodes', label: '节点列表', type: 'nodeNameList' },
      { key: 'items', label: '数组', type: 'list' },
      {
        key: 'selOpt',
        label: '下拉有值',
        type: 'select',
        options: [{ value: 'fast', label: '快' }],
      },
      { key: 'selEmpty', label: '下拉空', type: 'select' },
      { key: 'text', label: '文本', type: 'string' },
      { key: 'explicit', label: '显式', type: 'string', default: 'custom' },
    ]
    const cfg = buildDefaultPluginConfig({
      configSchema: { groups: [], fields },
    })
    expect(cfg).toEqual({
      numMin: 10,
      numZero: 0,
      flag: false,
      tint: '#00e5ff',
      pos: [0, 0, 0],
      curve: [
        [-1, 1, 0],
        [1, 1, 0],
      ],
      box: { min: [-1, 0, -1], max: [1, 2, 1] },
      nodes: [],
      items: [],
      selOpt: 'fast',
      selEmpty: '',
      text: '',
      explicit: 'custom',
    })

    expect(
      buildDefaultListItem([
        fields[0] ?? { key: 'a', label: 'a', type: 'string' },
      ]),
    ).toEqual({
      numMin: 10,
    })
    expect(buildDefaultPluginConfig(undefined)).toEqual({})
    expect(
      defaultValueForField({
        key: 'n',
        label: 'n',
        type: 'number',
        default: null,
      }),
    ).toBe(0)
  })

  /** 验证字段显隐条件在各类操作符与作用域下的求值结果。 */
  it('正确求值 eq、neq、in 与 self/root 作用域的 when 条件', () => {
    const noWhen: EffectPluginConfigField = {
      key: 'a',
      label: 'A',
      type: 'string',
    }
    expect(isFieldVisible(noWhen, {}, {})).toBe(true)

    const eqField: EffectPluginConfigField = {
      key: 'b',
      label: 'B',
      type: 'string',
      when: { field: 'mode', op: 'eq', value: 'pulse', scope: 'self' },
    }
    expect(isFieldVisible(eqField, { mode: 'pulse' }, {})).toBe(true)
    expect(isFieldVisible(eqField, { mode: 'steady' }, {})).toBe(false)

    const neqRootField: EffectPluginConfigField = {
      key: 'c',
      label: 'C',
      type: 'string',
      when: { field: 'theme', op: 'neq', value: 'off', scope: 'root' },
    }
    expect(
      isFieldVisible(neqRootField, { theme: 'off' }, { theme: 'neon' }),
    ).toBe(true)
    expect(
      isFieldVisible(neqRootField, { theme: 'neon' }, { theme: 'off' }),
    ).toBe(false)

    const inField: EffectPluginConfigField = {
      key: 'd',
      label: 'D',
      type: 'string',
      when: { field: 'kind', op: 'in', value: ['a', 'b'], scope: 'self' },
    }
    expect(isFieldVisible(inField, { kind: 'b' }, {})).toBe(true)
    expect(isFieldVisible(inField, { kind: 'c' }, {})).toBe(false)

    const nonArrayIn: EffectPluginConfigField = {
      key: 'e',
      label: 'E',
      type: 'string',
      when: { field: 'kind', op: 'in', value: 'not-array', scope: 'self' },
    }
    expect(isFieldVisible(nonArrayIn, { kind: 'a' }, {})).toBe(false)
  })

  /** 验证各类变量默认模拟初值的归一化结果。 */
  it('归一化数值、布尔、非有限与字符串变量的模拟初值', () => {
    expect(buildDefaultPluginVars(undefined)).toEqual({})
    const vars = buildDefaultPluginVars([
      makeVariable({ key: 'level', defaultValue: 72 }),
      makeVariable({ key: 'on', kind: 'boolean', defaultValue: true }),
      makeVariable({ key: 'off', kind: 'boolean', defaultValue: false }),
      makeVariable({ key: 'nanVar', defaultValue: Number.NaN }),
      makeVariable({ key: 'strVar', kind: 'enum', defaultValue: 'auto' }),
    ])
    expect(vars).toEqual({ level: 72, on: 1, off: 0, nanVar: 0, strVar: 0 })
  })

  /** 验证插件实例前缀随来源与版本状态按规则注入。 */
  it('按来源与版本状态决定是否为运行时实例注入受保护文件前缀', () => {
    const uploaded = makePlugin({ source: 'uploaded' })
    const draftVer = makeVersion({ status: 'draft' })
    const draftSpec = buildPluginInstanceSpec(uploaded, draftVer, { x: 1 })
    expect(draftSpec.key).toBe('preview_instance')
    expect(draftSpec.baseUrl).toContain(
      `/effect-plugins/${uploaded.id}/versions/${draftVer.version}/files/`,
    )
    expect(draftSpec.files).toEqual([
      {
        path: 'shader.json',
        sha256: 'deadbeef',
        contentType: 'application/json',
      },
    ])

    const emptyPublicVer = makeVersion({
      status: 'published',
      publicBaseUrl: '',
    })
    expect(
      buildPluginInstanceSpec(uploaded, emptyPublicVer, {}, 'custom_key')
        .baseUrl,
    ).toBeDefined()

    const publishedVer = makeVersion({
      status: 'published',
      publicBaseUrl: '/oss/effect-plugins/p-1/1.0.0',
    })
    expect(
      buildPluginInstanceSpec(uploaded, publishedVer, {}).baseUrl,
    ).toBeUndefined()

    const builtin = makePlugin({ source: 'builtin' })
    expect(
      buildPluginInstanceSpec(builtin, draftVer, {}).baseUrl,
    ).toBeUndefined()
  })

  /** 验证单个插件打包为 v2 定义时的坐标变换与缺省回退。 */
  it('将试演台当前插件打包为 v2 特效定义并覆盖坐标变换与缺省回退', () => {
    const plugin = makePlugin()
    const version = makeVersion()
    const withTransform = buildV2DefinitionFromPlugin({
      schemeName: '  储罐方案  ',
      description: '  说明  ',
      plugin,
      version,
      config: { color: '#ff00aa' },
      coordTransform: { position: [1, 2, 3], rotation: [0, 90, 0], scale: 1.5 },
    })
    expect(withTransform).toMatchObject({
      schemaVersion: 2,
      name: '储罐方案',
      description: '说明',
      coordTransform: { position: [1, 2, 3], rotation: [0, 90, 0], scale: 1.5 },
    })
    expect(withTransform.variables).toHaveLength(2)

    const fallbackPlugin = makePlugin({ slug: '' })
    const noVarsVersion = makeVersion({ manifest: {} })
    const minimal = buildV2DefinitionFromPlugin({
      schemeName: '   ',
      description: '',
      plugin: fallbackPlugin,
      version: noVarsVersion,
      config: {},
    })
    expect(minimal.name).toBe(fallbackPlugin.name)
    expect(minimal.description).toBe(fallbackPlugin.description)
    expect(minimal.coordTransform).toBeUndefined()
    expect(minimal.variables).toEqual([])
    expect(minimal.plugins).toEqual([
      expect.objectContaining({ key: 'plugin_1', config: {} }),
    ])
  })
})

/** 验证多插件特效组合编排的槽位创建、解析与变量收集契约。 */
describe('modelEffectComposer', () => {
  /** 验证槽位创建自动去重并处理空标识回退。 */
  it('创建去重插件槽位并处理空 slug 回退', () => {
    const plugin = makePlugin()
    const slot1 = createPluginSlot(plugin, [])
    const slot2 = createPluginSlot(plugin, [slot1])
    const slot3 = createPluginSlot(plugin, [slot1, slot2])
    expect(slot1.key).toBe('industrial_tank-liquid-level')
    expect(slot2.key).toBe('industrial_tank-liquid-level_2')
    expect(slot3.key).toBe('industrial_tank-liquid-level_3')

    const emptySlugSlot = createPluginSlot(makePlugin({ slug: '' }), [])
    expect(emptySlugSlot.key).toBe('plugin')
  })

  /** 验证 v2 定义往返解析、损坏槽位过滤与变量去重收集。 */
  it('往返解析 v2 定义并过滤损坏槽位与异常坐标变换', () => {
    const plugin = makePlugin({
      latestManifest: {
        entry: 'shader.json',
        variables: [
          makeVariable({ options: [{ value: 'a', label: 'A' }] }),
          makeVariable({
            key: 'bare',
            min: null,
            max: null,
            step: null,
            description: '',
            options: [],
          }),
        ],
      },
    })
    const slot1 = createPluginSlot(plugin, [])
    const missingPluginSlot = {
      ...slot1,
      key: 'orphan',
      pluginId: '',
      pluginSlug: 'unknown.plugin',
    }
    const defn = buildV2Definition({
      name: '   ',
      description: '  组合说明  ',
      coordTransform: { ...defaultCoordTransform(), scale: 2 },
      slots: [{ ...slot1, pluginId: '' }, slot1, missingPluginSlot],
      catalogBySlug: new Map([[plugin.slug, plugin]]),
    })
    expect(defn.schemaVersion).toBe(2)
    expect(defn.name).toBe('模型特效方案')
    expect(defn.description).toBe('组合说明')
    expect(defn.variables).toHaveLength(2)

    const parsed = parseV2Draft(defn)
    expect(parsed.coordTransform.scale).toBe(2)
    expect(parsed.slots).toHaveLength(3)

    const broken = parseV2Draft({
      plugins: [
        null,
        { key: '', pluginSlug: 'a' },
        { key: 'k1', pluginSlug: '' },
        {
          key: 'k2',
          pluginSlug: 'custom.fx',
          defaultEnabled: false,
          config: 'not-object',
        },
      ],
      coordTransform: {
        position: [1, 'bad', 3],
        rotation: [10],
        scale: -5,
      },
    })
    expect(broken.slots).toEqual([
      {
        key: 'k2',
        label: 'custom.fx',
        pluginId: '',
        pluginSlug: 'custom.fx',
        pluginVersion: '1.0.0',
        defaultEnabled: false,
        config: {},
      },
    ])
    expect(broken.coordTransform).toEqual({
      position: [1, 0, 3],
      rotation: [0, 0, 0],
      scale: 1,
    })

    const emptyParsed = parseV2Draft({ plugins: 'not-array' })
    expect(emptyParsed.slots).toEqual([])
    expect(emptyParsed.coordTransform).toEqual(defaultCoordTransform())

    const noVarPlugin = makePlugin({
      slug: 'no.vars',
      latestManifest: {},
    })
    const vars = collectVariablesForSlots(
      [
        slot1,
        { ...slot1, key: 's2' },
        { ...slot1, key: 's3', pluginSlug: 'no.vars' },
      ],
      new Map([
        [plugin.slug, plugin],
        [noVarPlugin.slug, noVarPlugin],
      ]),
    )
    expect(vars).toHaveLength(2)
  })
})

/** 验证特效插件目录 composable 的筛选、错误与竞态控制。 */
describe('useEffectPluginCatalog', () => {
  /** 挂载目录状态测试宿主并返回控制句柄。 */
  function mountCatalog(): {
    state: EffectPluginCatalogState
    unmount: () => void
  } {
    let captured: EffectPluginCatalogState | null = null
    const Host = defineComponent({
      /** 初始化并捕获目录状态控制器。 */
      setup() {
        captured = useEffectPluginCatalog()
        return () => null
      },
    })
    const wrapper = mount(Host)
    if (captured === null) throw new Error('useEffectPluginCatalog 未初始化')
    return { state: captured, unmount: () => wrapper.unmount() }
  }

  /** 验证筛选、分页、每页条数与清空筛选后的重新拉取行为。 */
  it('按筛选条件加载目录并在 clearFilters 时重置后重新拉取', async () => {
    const sample = makePlugin()
    apiMocks.listEffectPlugins.mockResolvedValue({
      items: [sample],
      page: 1,
      size: 12,
      total: 1,
      esmEnabled: false,
    })

    const { state, unmount } = mountCatalog()
    state.keyword.value = '液位'
    state.category.value = 'fluid'
    state.runtime.value = 'shader'
    state.source.value = 'uploaded'
    state.status.value = 'published'

    await state.reload()
    expect(apiMocks.listEffectPlugins).toHaveBeenCalledWith(
      {
        q: '液位',
        category: 'fluid',
        runtime: 'shader',
        source: 'uploaded',
        status: 'published',
        page: 1,
        size: 12,
      },
      expect.any(AbortSignal),
    )
    expect(state.items.value).toEqual([sample])
    expect(state.total.value).toBe(1)
    expect(state.esmEnabled.value).toBe(false)
    expect(state.loading.value).toBe(false)
    expect(state.error.value).toBe('')

    state.setPage(2)
    await flushPromises()
    expect(apiMocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, size: 12 }),
      expect.any(AbortSignal),
    )

    state.setSize(24)
    await flushPromises()
    expect(state.page.value).toBe(1)
    expect(apiMocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 1, size: 24 }),
      expect.any(AbortSignal),
    )

    state.clearFilters()
    await flushPromises()
    expect(state.keyword.value).toBe('')
    expect(state.category.value).toBe('')
    expect(state.runtime.value).toBe('')
    expect(state.source.value).toBe('')
    expect(state.status.value).toBe('')
    expect(apiMocks.listEffectPlugins).toHaveBeenLastCalledWith(
      {
        q: undefined,
        category: undefined,
        runtime: undefined,
        source: undefined,
        status: undefined,
        page: 1,
        size: 24,
      },
      expect.any(AbortSignal),
    )
    unmount()
  })

  /** 验证加载失败与非 Error 异常时的错误文案处理。 */
  it('请求失败时写入错误文案，非 Error 异常使用兜底提示', async () => {
    const { state, unmount } = mountCatalog()
    apiMocks.listEffectPlugins.mockRejectedValueOnce(new Error('平台超时'))
    await state.reload()
    expect(state.error.value).toBe('平台超时')
    expect(state.loading.value).toBe(false)

    apiMocks.listEffectPlugins.mockRejectedValueOnce('raw-error')
    await state.reload()
    expect(state.error.value).toBe('加载特效列表失败')
    unmount()
  })

  /** 验证连续刷新与卸载时中止旧请求并忽略乱序响应。 */
  it('快速连续刷新时中止旧请求，乱序返回的旧结果或旧异常不会覆盖最新状态', async () => {
    /**
     * 兑现首个挂起的目录请求。
     * @param val 目录响应列表
     */
    let resolveFirst: (val: EffectPluginList) => void = () => undefined
    /**
     * 拒绝第二个挂起的目录请求。
     * @param err 失败原因
     */
    let rejectSecond: (err: unknown) => void = () => undefined
    const signals: (AbortSignal | undefined)[] = []

    apiMocks.listEffectPlugins
      .mockImplementationOnce(
        (_q, signal) =>
          new Promise((resolve) => {
            signals.push(signal)
            resolveFirst = resolve
          }),
      )
      .mockImplementationOnce(
        (_q, signal) =>
          new Promise((_resolve, reject) => {
            signals.push(signal)
            rejectSecond = reject
          }),
      )
      .mockImplementationOnce((_q, signal) => {
        signals.push(signal)
        return Promise.resolve({
          items: [makePlugin({ id: 'latest-plugin', name: '最新插件' })],
          page: 1,
          size: 100,
          total: 1,
          esmEnabled: true,
        })
      })

    const { state, unmount } = mountCatalog()
    const p1 = state.reload()
    const p2 = state.reload()
    const p3 = state.reload()

    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(true)
    expect(signals[2]?.aborted).toBe(false)

    await p3
    expect(state.items.value[0]?.id).toBe('latest-plugin')

    resolveFirst({
      items: [makePlugin({ id: 'stale-plugin' })],
      page: 1,
      size: 100,
      total: 99,
      esmEnabled: false,
    })
    rejectSecond(new Error('过期错误'))
    await Promise.all([p1, p2])

    expect(state.items.value[0]?.id).toBe('latest-plugin')
    expect(state.total.value).toBe(1)
    expect(state.error.value).toBe('')
    expect(state.loading.value).toBe(false)

    let unmountSignal: AbortSignal | undefined
    apiMocks.listEffectPlugins.mockImplementationOnce(
      (_q, signal) =>
        new Promise(() => {
          unmountSignal = signal
        }),
    )
    void state.reload()
    expect(unmountSignal?.aborted).toBe(false)
    unmount()
    expect(unmountSignal?.aborted).toBe(true)
  })

  /** 验证非首页结果为空且仍有数据时回退至有效末页重新加载。 */
  it('末页删空且仍有数据时回退至有效末页重新加载，总数为零时不循环请求', async () => {
    const pluginOnPage2 = makePlugin({ id: 'p-last', name: '第二页插件' })
    apiMocks.listEffectPlugins
      .mockResolvedValueOnce({
        items: [],
        page: 4,
        size: 12,
        total: 24,
        esmEnabled: true,
      })
      .mockResolvedValueOnce({
        items: [pluginOnPage2],
        page: 2,
        size: 12,
        total: 24,
        esmEnabled: true,
      })

    const { state, unmount } = mountCatalog()
    state.page.value = 4
    await state.reload()

    expect(state.page.value).toBe(2)
    expect(state.items.value).toEqual([pluginOnPage2])
    expect(state.loading.value).toBe(false)
    expect(state.hasLoaded.value).toBe(true)
    expect(apiMocks.listEffectPlugins).toHaveBeenCalledTimes(2)
    expect(apiMocks.listEffectPlugins).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ page: 4, size: 12 }),
      expect.any(AbortSignal),
    )
    expect(apiMocks.listEffectPlugins).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ page: 2, size: 12 }),
      expect.any(AbortSignal),
    )

    apiMocks.listEffectPlugins.mockClear()
    apiMocks.listEffectPlugins.mockResolvedValueOnce({
      items: [],
      page: 2,
      size: 12,
      total: 0,
      esmEnabled: true,
    })
    await state.reload()
    expect(state.page.value).toBe(2)
    expect(state.items.value).toEqual([])
    expect(apiMocks.listEffectPlugins).toHaveBeenCalledTimes(1)
    unmount()
  })
})
