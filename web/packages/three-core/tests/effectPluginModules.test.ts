/**
 * @fileoverview 验证三维特效插件运行时各独立模块契约，覆盖内置适配器、模块加载与熔断、资源校验追踪及模式解析。
 */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import {
  createBuiltinPluginInstance,
  loadDeclarativeTemplatePlugin,
  resolveBuiltinTargetKind,
} from '../src/modelEffects/builtinPluginRuntime'
import {
  loadEsmPlugin,
  wrapWithCircuitBreaker,
} from '../src/modelEffects/esmPluginRuntime'
import {
  createPluginAssetLoader,
  resolvePluginBundleFileUrl,
} from '../src/modelEffects/pluginFiles'
import {
  ResourceTracker,
  SAFE_THREE_API,
  inspectModelStructure,
  isStandardMaterial,
  type EffectFrameState,
  type EffectPluginContext,
  type EffectPluginInstanceSpec,
} from '../src/modelEffects/pluginTypes'
import {
  parseBuiltinLayerSpec,
  parseEffectXraySpec,
  parseModelEffectPackage,
} from '../src/modelEffects/schema'
import { loadShaderPlugin } from '../src/modelEffects/shaderPluginRuntime'

/**
 * 构造测试用特效帧状态对象。
 * @param overrides 需要覆盖的帧状态字段
 */
function makeFrame(
  overrides: Partial<EffectFrameState> = {},
): EffectFrameState {
  return {
    dt: 0.016,
    elapsed: 1.5,
    worldScale: 1,
    motionScale: 1,
    readVar: () => 50,
    ...overrides,
  }
}

/**
 * 创建包含指定名称网格的测试模型组。
 * @param names 网格节点名称列表
 */
function makeModelWithNamedMesh(names: readonly string[]): THREE.Group {
  const root = new THREE.Group()
  for (const name of names) {
    const mat = new THREE.MeshStandardMaterial({ name: `${name}Mat` })
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)
    mesh.name = name
    root.add(mesh)
  }
  return root
}

/**
 * 构造测试用特效插件运行上下文与资源追踪器。
 * @param options 上下文自定义选项
 */
function makePluginContext(
  options: {
    root?: THREE.Group
    modelRoot?: THREE.Object3D
    config?: Readonly<Record<string, unknown>>
    readVar?: (key: string) => number
    loadAssetText?: (relPath: string) => Promise<string>
    tracker?: ResourceTracker
  } = {},
): { ctx: EffectPluginContext; tracker: ResourceTracker } {
  const root = options.root ?? new THREE.Group()
  const modelRoot = options.modelRoot ?? root
  const tracker = options.tracker ?? new ResourceTracker()
  const ctx: EffectPluginContext = {
    THREE: SAFE_THREE_API,
    root,
    modelRoot,
    config: options.config ?? {},
    worldScale: 1,
    readVar: options.readVar ?? (() => 0),
    findNode: () => null,
    findMaterials: () => [],
    track: (res) => tracker.track(res),
    loadAssetText: options.loadAssetText ?? (() => Promise.resolve('')),
    loadAssetBlobUrl: () => Promise.resolve('blob:mock'),
  }
  return { ctx, tracker }
}

/**
 * 构造测试用特效插件实例规格。
 * @param overrides 需要覆盖的规格字段
 */
function makePluginSpec(
  overrides: Partial<EffectPluginInstanceSpec> = {},
): EffectPluginInstanceSpec {
  return {
    key: 'fx-1',
    label: '测试插件',
    pluginId: '0192f0aa-0000-7000-8000-000000000001',
    pluginSlug: 'custom.demo',
    pluginVersion: '1.0.0',
    runtime: 'shader',
    entryFile: 'shader.json',
    checksum: '',
    source: 'uploaded',
    defaultEnabled: true,
    config: {},
    files: [],
    ...overrides,
  }
}

/**
 * 计算文本内容的 SHA-256 十六进制摘要。
 * @param text 待计算摘要的文本
 */
async function sha256HexOf(text: string): Promise<string> {
  const encoded = new TextEncoder().encode(text)
  const digest = await crypto.subtle.digest('SHA-256', encoded)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * 模拟动态模块导入所需的对象地址创建与回收桩。
 * @param source 模块源码文本
 */
function stubEsmBlobImport(source: string): {
  createSpy: ReturnType<typeof vi.spyOn>
  revokeSpy: ReturnType<typeof vi.spyOn>
} {
  const dataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`
  const createSpy = vi.spyOn(URL, 'createObjectURL').mockReturnValue(dataUrl)
  const revokeSpy = vi
    .spyOn(URL, 'revokeObjectURL')
    .mockImplementation(() => undefined)
  return { createSpy, revokeSpy }
}

afterEach(() => {
  resetTwinModelHost()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 验证内置插件适配器与声明式模板加载契约。 */
describe('builtinPluginRuntime 内置与声明式模板适配器', () => {
  /** 验证内置目标标识按插件标识与入口名正确映射。 */
  it.each([
    ['builtin.airflow', 'builtin:airflow', 'airflow'],
    ['builtin.airflow', '', 'airflow'],
    ['', 'airflow', 'airflow'],
    ['builtin.thermal', 'builtin:thermal', 'thermal'],
    ['builtin.thermal', '', 'thermal'],
    ['builtin.mechanics', 'builtin:mechanics', 'mechanics'],
    ['builtin.mechanics', '', 'mechanics'],
    ['builtin.holo-floor', 'builtin:holoFloor', 'holoFloor'],
    ['builtin.holo-floor', '', 'holoFloor'],
    ['builtin.material-theme-xray', 'builtin:xray', 'xray'],
    ['materialThemeXray', '', 'xray'],
    ['custom.unknown', 'custom.entry', null],
  ] as const)(
    'resolveBuiltinTargetKind 映射 (%s, %s) -> %s',
    (slug, entry, expected) => {
      expect(resolveBuiltinTargetKind(slug, entry)).toBe(expected)
    },
  )

  /** 验证四类内置图层支持挂载、步进、热更新与销毁。 */
  it('挂载、步进、热更新并销毁 airflow/thermal/mechanics/holoFloor 四类内置图层', () => {
    const modelRoot = makeModelWithNamedMesh(['FanRotor', 'Housing'])
    const cases: ReadonlyArray<{
      target: 'airflow' | 'thermal' | 'mechanics' | 'holoFloor'
      initialConfig: Readonly<Record<string, unknown>>
      nextConfig: Readonly<Record<string, unknown>>
    }> = [
      {
        target: 'airflow',
        initialConfig: {
          particleCount: 12,
          streamlines: [
            {
              points: [
                [-2, 1, 0],
                [2, 1, 0],
              ],
            },
          ],
        },
        nextConfig: { particleCount: 8 },
      },
      {
        target: 'thermal',
        initialConfig: {
          chambers: [{ key: 'cool', intensityVar: 'coolingValve' }],
        },
        nextConfig: { chambers: [] },
      },
      {
        target: 'mechanics',
        initialConfig: {
          beaconTower: [1, 2.5, 0],
        },
        nextConfig: {
          beaconTower: { position: [0, 3, 0], height: 0.8 },
        },
      },
      {
        target: 'holoFloor',
        initialConfig: { width: 6, depth: 4, gridSize: 8 },
        nextConfig: { width: 10, depth: 5, gridSize: 10 },
      },
    ]

    for (const item of cases) {
      const root = new THREE.Group()
      const { ctx } = makePluginContext({
        root,
        modelRoot,
        config: item.initialConfig,
        readVar: () => 40,
      })
      const inst = createBuiltinPluginInstance(item.target)
      inst.update?.(ctx, makeFrame())
      inst.dispose?.(ctx)

      void inst.mount(ctx)
      expect(root.children.length).toBeGreaterThan(0)
      inst.update?.(ctx, makeFrame())

      void inst.applyConfig?.(ctx, item.nextConfig)
      expect(root.children.length).toBeGreaterThan(0)
      inst.update?.(ctx, makeFrame({ elapsed: 2.5 }))
      if (item.target === 'holoFloor') {
        inst.update?.(
          ctx,
          makeFrame({
            elapsed: 3.0,
            readVar: (k) => (k === 'fanFrequency' ? 40 : 0),
          }),
        )
      }

      inst.dispose?.(ctx)
      expect(root.children).toHaveLength(0)
    }
  })

  /** 验证机械信标配置校验及透视插件的显式节点、自动扫描与空模型兜底行为。 */
  it('mechanics 配置忽略非三元数组 beaconTower 且 xray 支持显式节点、自动扫描与空模型兜底', () => {
    const mechanicsInst = createBuiltinPluginInstance('mechanics')
    const mechCtx = makePluginContext({
      config: { beaconTower: [1, Number.NaN, 3] },
    }).ctx
    void mechanicsInst.mount(mechCtx)
    expect(mechCtx.root.children.length).toBeGreaterThan(0)
    mechanicsInst.dispose?.(mechCtx)

    const explicitModel = makeModelWithNamedMesh(['OuterShell'])
    const explicitCtx = makePluginContext({
      modelRoot: explicitModel,
      config: { shellNodeNames: ['OuterShell', 123] },
    }).ctx
    const xrayExplicit = createBuiltinPluginInstance('xray')
    void xrayExplicit.mount(explicitCtx)
    const explicitMesh = explicitModel.getObjectByName('OuterShell')
    expect(explicitMesh).toBeInstanceOf(THREE.Mesh)
    if (explicitMesh instanceof THREE.Mesh) {
      const mat = explicitMesh.material
      expect(mat).toBeInstanceOf(THREE.MeshStandardMaterial)
      if (mat instanceof THREE.MeshStandardMaterial) {
        expect(mat.transparent).toBe(true)
      }
    }
    expect(xrayExplicit.update?.(explicitCtx, makeFrame())).toBeUndefined()
    xrayExplicit.dispose?.(explicitCtx)

    const scannedModel = makeModelWithNamedMesh([
      'ShellA',
      'ShellB',
      'ShellC',
      'ShellD',
      'ShellE',
      'ShellF',
      'ShellG',
    ])
    scannedModel.add(new THREE.Group())
    scannedModel.add(
      new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial()),
    )
    const scannedCtx = makePluginContext({
      modelRoot: scannedModel,
      config: {},
    }).ctx
    const xrayScanned = createBuiltinPluginInstance('xray')
    void xrayScanned.mount(scannedCtx)
    void xrayScanned.applyConfig?.(scannedCtx, { shellOpacity: 0.25 })
    const firstScanned = scannedModel.getObjectByName('ShellA')
    expect(firstScanned).toBeInstanceOf(THREE.Mesh)
    if (firstScanned instanceof THREE.Mesh) {
      const mat = firstScanned.material
      if (mat instanceof THREE.MeshStandardMaterial) {
        expect(mat.opacity).toBeCloseTo(0.25)
      }
    }
    xrayScanned.dispose?.(scannedCtx)

    const emptyModel = new THREE.Group()
    const emptyCtx = makePluginContext({
      modelRoot: emptyModel,
      config: {},
    }).ctx
    const xrayEmpty = createBuiltinPluginInstance('xray')
    void xrayEmpty.mount(emptyCtx)
    xrayEmpty.dispose?.(emptyCtx)
    expect(emptyModel.children).toHaveLength(0)
  })

  /** 验证声明式模板解析合法配置并拒绝非法结构与未知目标。 */
  it('loadDeclarativeTemplatePlugin 解析合法模板与默认值，拒绝非对象与未知目标', async () => {
    const root = new THREE.Group()
    const { ctx } = makePluginContext({
      root,
      config: { depth: 5 },
      loadAssetText: () =>
        Promise.resolve(
          JSON.stringify({
            targetKind: 'holoFloor',
            defaults: { width: 12, depth: 3 },
          }),
        ),
    })
    const inst = await loadDeclarativeTemplatePlugin(ctx, 'template.json')
    await inst.mount(ctx)
    expect(root.children.length).toBeGreaterThan(0)
    inst.dispose?.(ctx)

    const noDefaultsCtx = makePluginContext({
      loadAssetText: () =>
        Promise.resolve(
          JSON.stringify({ targetKind: 'airflow', defaults: [1, 2] }),
        ),
    }).ctx
    const instNoDefaults = await loadDeclarativeTemplatePlugin(
      noDefaultsCtx,
      'template.json',
    )
    await instNoDefaults.mount(noDefaultsCtx)
    expect(noDefaultsCtx.root.children.length).toBeGreaterThan(0)
    instNoDefaults.dispose?.(noDefaultsCtx)

    const arrayCtx = makePluginContext({
      loadAssetText: () => Promise.resolve('[1, 2, 3]'),
    }).ctx
    await expect(
      loadDeclarativeTemplatePlugin(arrayCtx, 'bad.json'),
    ).rejects.toThrow('declarative 模板必须是 JSON 对象')

    const missingTargetCtx = makePluginContext({
      loadAssetText: () => Promise.resolve(JSON.stringify({ targetKind: 99 })),
    }).ctx
    await expect(
      loadDeclarativeTemplatePlugin(missingTargetCtx, 'bad.json'),
    ).rejects.toThrow('不受支持的声明式模板目标')
  })
})

/** 验证动态模块插件加载与熔断保护契约。 */
describe('esmPluginRuntime 熔断器与动态模块加载', () => {
  /** 验证挂载阶段抛出异常时触发熔断、安全卸载并透传错误。 */
  it('mount 抛 Error 或非 Error 时熔断、安全卸载并向上抛出', async () => {
    const onTripError = vi.fn()
    const badDispose = vi.fn(() => {
      throw new Error('dispose boom')
    })
    const wrappedErr = wrapWithCircuitBreaker(
      {
        mount: () => {
          throw new Error('mount failed')
        },
        dispose: badDispose,
      },
      onTripError,
    )
    const { ctx } = makePluginContext()
    await expect(wrappedErr.mount(ctx)).rejects.toThrow('mount failed')
    expect(onTripError).toHaveBeenCalledWith('mount failed')
    expect(badDispose).toHaveBeenCalledTimes(1)

    const onTripStr = vi.fn()
    const plainThrowSrc = `export default () => ({ mount() { throw 'plain-failure'; } });`
    stubEsmBlobImport(plainThrowSrc)
    const plainCtx = makePluginContext({
      loadAssetText: () => Promise.resolve(plainThrowSrc),
    }).ctx
    const wrappedStr = await loadEsmPlugin(plainCtx, 'plain.mjs', onTripStr)
    await expect(wrappedStr.mount(plainCtx)).rejects.toBe('plain-failure')
    expect(onTripStr).toHaveBeenCalledWith('plain-failure')
  })

  /** 验证成功回调清零错误计数、配置更新失败熔断及熔断后跳过后续调用。 */
  it('applyConfig 与 update 成功重置错误计数，applyConfig 失败触发熔断且已熔断后空转', async () => {
    let shouldFailUpdate = false
    let shouldFailConfig = false
    const onTrip = vi.fn()
    const disposeSpy = vi.fn()
    const updateSpy = vi.fn(() => {
      if (shouldFailUpdate) throw new Error('frame err')
    })
    const applySpy = vi.fn(() => {
      if (shouldFailConfig) throw new Error('config err')
    })
    const wrapped = wrapWithCircuitBreaker(
      {
        mount: () => undefined,
        update: updateSpy,
        applyConfig: applySpy,
        dispose: disposeSpy,
      },
      onTrip,
    )
    const { ctx } = makePluginContext()
    const frame = makeFrame()
    await wrapped.mount(ctx)

    shouldFailUpdate = true
    wrapped.update?.(ctx, frame)
    wrapped.update?.(ctx, frame)
    shouldFailUpdate = false
    wrapped.update?.(ctx, frame)
    expect(onTrip).not.toHaveBeenCalled()

    shouldFailUpdate = true
    wrapped.update?.(ctx, frame)
    wrapped.update?.(ctx, frame)
    await wrapped.applyConfig?.(ctx, { speed: 2 })
    wrapped.update?.(ctx, frame)
    wrapped.update?.(ctx, frame)
    expect(onTrip).not.toHaveBeenCalled()

    shouldFailConfig = true
    await wrapped.applyConfig?.(ctx, { speed: 3 })
    expect(onTrip).toHaveBeenCalledWith('config err')
    expect(disposeSpy).toHaveBeenCalledTimes(1)

    const callsBefore = updateSpy.mock.calls.length
    wrapped.update?.(ctx, frame)
    await wrapped.applyConfig?.(ctx, { speed: 4 })
    expect(updateSpy).toHaveBeenCalledTimes(callsBefore)
    expect(applySpy).toHaveBeenCalledTimes(2)
  })

  /** 验证缺乏可选生命周期钩子及显式销毁后安全跳过。 */
  it('缺少可选回调与显式 dispose 后跳过执行', async () => {
    const onTrip = vi.fn()
    const disposeSpy = vi.fn()
    const wrapped = wrapWithCircuitBreaker(
      { mount: () => undefined, dispose: disposeSpy },
      onTrip,
    )
    const { ctx } = makePluginContext()
    await wrapped.mount(ctx)
    wrapped.update?.(ctx, makeFrame())
    await wrapped.applyConfig?.(ctx, {})
    wrapped.dispose?.(ctx)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
    expect(onTrip).not.toHaveBeenCalled()
  })

  /** 验证完整动态模块工厂的导入执行、上下文绑定与临时地址回收。 */
  it('loadEsmPlugin 导入完整 ESM 工厂、保持 this 绑定并在 finally 释放 ObjectURL', async () => {
    const source = `
      export default function createPlugin() {
        return {
          scale: 1,
          mount(ctx) {
            const mesh = new ctx.THREE.Mesh(
              new ctx.THREE.BoxGeometry(1, 1, 1),
              new ctx.THREE.MeshBasicMaterial()
            );
            mesh.name = 'esm-box';
            ctx.root.add(mesh);
          },
          applyConfig(ctx, next) {
            this.scale = Number(next.scale ?? 1);
            const obj = ctx.root.getObjectByName('esm-box');
            if (obj) obj.scale.setScalar(this.scale);
          },
          update(ctx, frame) {
            const obj = ctx.root.getObjectByName('esm-box');
            if (obj) obj.rotation.y = frame.elapsed * this.scale;
          },
          dispose(ctx) {
            ctx.root.userData.disposedByEsm = true;
          },
        };
      }
    `
    const { revokeSpy } = stubEsmBlobImport(source)
    const root = new THREE.Group()
    const { ctx } = makePluginContext({
      root,
      loadAssetText: () => Promise.resolve(source),
    })
    const onTrip = vi.fn()
    const inst = await loadEsmPlugin(ctx, 'entry.mjs', onTrip)
    expect(revokeSpy).toHaveBeenCalledTimes(1)

    await inst.mount(ctx)
    const box = root.getObjectByName('esm-box')
    expect(box).toBeInstanceOf(THREE.Mesh)
    await inst.applyConfig?.(ctx, { scale: 2 })
    expect(box?.scale.x).toBe(2)
    inst.update?.(ctx, makeFrame({ elapsed: 0.5 }))
    expect(box?.rotation.y).toBeCloseTo(1.0)
    inst.dispose?.(ctx)
    expect(root.userData.disposedByEsm).toBe(true)
    expect(onTrip).not.toHaveBeenCalled()
  })

  /** 验证精简动态模块兼容以及非法模块导出与返回值的拒绝行为。 */
  it('loadEsmPlugin 支持仅含 mount 的精简实例，并拒绝缺少默认工厂或无 mount 的返回值', async () => {
    const minimalSrc = `export default () => ({ mount(ctx) { ctx.root.userData.ok = true; } });`
    const { revokeSpy: revokeMin } = stubEsmBlobImport(minimalSrc)
    const root = new THREE.Group()
    const minCtx = makePluginContext({
      root,
      loadAssetText: () => Promise.resolve(minimalSrc),
    }).ctx
    const minimalInst = await loadEsmPlugin(minCtx, 'min.mjs', vi.fn())
    await minimalInst.mount(minCtx)
    minimalInst.update?.(minCtx, makeFrame())
    await minimalInst.applyConfig?.(minCtx, {})
    minimalInst.dispose?.(minCtx)
    expect(root.userData.ok).toBe(true)
    expect(revokeMin).toHaveBeenCalledTimes(1)

    vi.restoreAllMocks()
    const noDefaultSrc = `export const version = 1;`
    const { revokeSpy: revokeNoDef } = stubEsmBlobImport(noDefaultSrc)
    const noDefCtx = makePluginContext({
      loadAssetText: () => Promise.resolve(noDefaultSrc),
    }).ctx
    await expect(loadEsmPlugin(noDefCtx, 'nodef.mjs', vi.fn())).rejects.toThrow(
      'ESM 插件缺少 export default 工厂函数',
    )
    expect(revokeNoDef).toHaveBeenCalledTimes(1)

    vi.restoreAllMocks()
    const badReturnSrc = `export default () => ({ notMount: true });`
    const { revokeSpy: revokeBad } = stubEsmBlobImport(badReturnSrc)
    const badCtx = makePluginContext({
      loadAssetText: () => Promise.resolve(badReturnSrc),
    }).ctx
    await expect(loadEsmPlugin(badCtx, 'bad.mjs', vi.fn())).rejects.toThrow(
      'ESM 插件工厂必须返回包含 mount(ctx) 方法的对象',
    )
    expect(revokeBad).toHaveBeenCalledTimes(1)
  })
})

/** 验证插件文件路径解析、完整性校验与受控资源加载契约。 */
describe('pluginFiles 路径解析、SHA-256 完整性与受控资源加载器', () => {
  /** 验证文件地址拼接编码、宿主回退与非法路径拦截。 */
  it('resolvePluginBundleFileUrl 拼接 baseUrl（含/不含尾斜杠）、编码分段、回退宿主与拦截非法路径', () => {
    const withSlash = makePluginSpec({ baseUrl: '/api/files/' })
    expect(resolvePluginBundleFileUrl(withSlash, '/shaders/my frag.glsl')).toBe(
      '/api/files/shaders/my%20frag.glsl',
    )

    const withoutSlash = makePluginSpec({ baseUrl: '/api/files' })
    expect(resolvePluginBundleFileUrl(withoutSlash, 'entry.mjs')).toBe(
      '/api/files/entry.mjs',
    )

    const blankBase = makePluginSpec({ baseUrl: '   ' })
    expect(() => resolvePluginBundleFileUrl(blankBase, 'shader.json')).toThrow(
      '无法解析插件文件地址',
    )

    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveEffectPluginFileUrl: (id, ver, rel) =>
        `/oss/plugins/${id}/${ver}/${rel}`,
    })
    expect(resolvePluginBundleFileUrl(blankBase, 'shader.json')).toBe(
      '/oss/plugins/0192f0aa-0000-7000-8000-000000000001/1.0.0/shader.json',
    )

    for (const bad of [
      '',
      '   ',
      '../secret',
      'a\\b',
      'https://evil/a.js',
      'entry.mjs?x=1',
      'entry.mjs#frag',
      '%2e%2e/secret',
      'a\nb',
      'a\u007fb',
      './entry.mjs',
      'a//b.mjs',
    ]) {
      expect(() => resolvePluginBundleFileUrl(withSlash, bad)).toThrow(
        '非法插件资源路径',
      )
    }
  })

  /** 验证资源加载器的请求头、取消信号、完整性校验、降级与对象地址回收。 */
  it('createPluginAssetLoader 支持 headers/signal、SHA-256 核验、crypto 缺失降级与 BlobUrl 追踪', async () => {
    const bodyText = 'uniform float uTime; // 中文注释'
    const validHash = await sha256HexOf(bodyText)
    const fetchMock = vi.fn(() =>
      Promise.resolve(
        new Response(bodyText, {
          status: 200,
          headers: { 'content-type': 'text/plain; charset=utf-8' },
        }),
      ),
    )
    vi.stubGlobal('fetch', fetchMock)

    const tracker = new ResourceTracker()
    const okSpec = makePluginSpec({
      baseUrl: '/files/',
      files: [
        { path: 'shaders/a.glsl', sha256: validHash },
        { path: 'shaders/empty-hash.glsl', sha256: '' },
      ],
    })
    const loader = createPluginAssetLoader(okSpec, tracker, {
      Authorization: 'Bearer token-1',
    })
    const controller = new AbortController()
    const text = await loader.loadText('shaders/a.glsl', controller.signal)
    expect(text).toBe(bodyText)
    expect(fetchMock).toHaveBeenCalledWith(
      '/files/shaders/a.glsl',
      expect.objectContaining({
        signal: controller.signal,
        headers: { Authorization: 'Bearer token-1' },
      }),
    )

    expect(await loader.loadText('shaders/empty-hash.glsl')).toBe(bodyText)

    const mismatchSpec = makePluginSpec({
      baseUrl: '/files/',
      files: [{ path: 'shaders/a.glsl', sha256: '0'.repeat(64) }],
    })
    const mismatchLoader = createPluginAssetLoader(mismatchSpec, tracker)
    await expect(mismatchLoader.loadText('shaders/a.glsl')).rejects.toThrow(
      '插件文件完整性校验失败',
    )

    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('denied', { status: 403 }))),
    )
    await expect(loader.loadText('shaders/a.glsl')).rejects.toThrow('HTTP 403')

    const revokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:tracked-1')
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers(),
          arrayBuffer: () =>
            Promise.resolve(new TextEncoder().encode('bin').buffer),
        }),
      ),
    )
    const blobUrl = await loader.loadBlobUrl('textures/mask.bin')
    expect(blobUrl).toBe('blob:tracked-1')
    tracker.dispose()
    expect(revokeSpy).toHaveBeenCalledWith('blob:tracked-1')

    vi.stubGlobal('crypto', {})
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(bodyText, { status: 200 }))),
    )
    expect(await mismatchLoader.loadText('shaders/a.glsl')).toBe(bodyText)
  })
})

/** 验证插件资源追踪器、材质判定及模型结构扫描契约。 */
describe('pluginTypes 资源追踪器、材质判定与模型结构扫描', () => {
  /** 验证资源追踪器回收各类场景对象、吞掉释放异常并回收对象地址。 */
  it('ResourceTracker 回收 Mesh(单/多材质)/Points/Line/Sprite 子图、兜底资源异常并释放 BlobUrl', () => {
    const tracker = new ResourceTracker()
    const throwingRes = {
      dispose: vi.fn(() => {
        throw new Error('already disposed')
      }),
    }
    const okRes = { dispose: vi.fn() }
    tracker.track(throwingRes)
    tracker.track(okRes)
    tracker.trackBlobUrl('blob:url-1')

    const revokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)

    const group = new THREE.Group()
    const meshGeom = new THREE.BoxGeometry()
    const meshMatA = new THREE.MeshBasicMaterial()
    const meshMatB = new THREE.MeshStandardMaterial()
    const meshGeomDispose = vi.spyOn(meshGeom, 'dispose')
    const meshMatADispose = vi.spyOn(meshMatA, 'dispose')
    const meshMatBDispose = vi.spyOn(meshMatB, 'dispose')
    group.add(new THREE.Mesh(meshGeom, [meshMatA, meshMatB]))

    const ptsGeom = new THREE.BufferGeometry()
    const ptsMat = new THREE.PointsMaterial()
    const ptsGeomDispose = vi.spyOn(ptsGeom, 'dispose')
    const ptsMatDispose = vi.spyOn(ptsMat, 'dispose')
    group.add(new THREE.Points(ptsGeom, ptsMat))

    const lineGeom = new THREE.BufferGeometry()
    const lineMat = new THREE.LineBasicMaterial()
    const lineGeomDispose = vi.spyOn(lineGeom, 'dispose')
    const lineMatDispose = vi.spyOn(lineMat, 'dispose')
    group.add(new THREE.Line(lineGeom, lineMat))

    const spriteMat = new THREE.SpriteMaterial()
    const spriteMatDispose = vi.spyOn(spriteMat, 'dispose')
    group.add(new THREE.Sprite(spriteMat))

    group.add(new THREE.Group())

    tracker.dispose(group)

    expect(group.children).toHaveLength(0)
    expect(throwingRes.dispose).toHaveBeenCalledTimes(1)
    expect(okRes.dispose).toHaveBeenCalledTimes(1)
    expect(revokeSpy).toHaveBeenCalledWith('blob:url-1')
    expect(meshGeomDispose).toHaveBeenCalledTimes(1)
    expect(meshMatADispose).toHaveBeenCalledTimes(1)
    expect(meshMatBDispose).toHaveBeenCalledTimes(1)
    expect(ptsGeomDispose).toHaveBeenCalledTimes(1)
    expect(ptsMatDispose).toHaveBeenCalledTimes(1)
    expect(lineGeomDispose).toHaveBeenCalledTimes(1)
    expect(lineMatDispose).toHaveBeenCalledTimes(1)
    expect(spriteMatDispose).toHaveBeenCalledTimes(1)
  })

  /** 验证标准材质判定与模型结构扫描过滤特效节点。 */
  it('isStandardMaterial 与 inspectModelStructure 正确区分材质并过滤 model-effect-* 节点', () => {
    expect(isStandardMaterial(new THREE.MeshStandardMaterial())).toBe(true)
    expect(isStandardMaterial(new THREE.MeshBasicMaterial())).toBe(false)
    expect(isStandardMaterial({ isMeshStandardMaterial: true })).toBe(false)
    expect(isStandardMaterial(null)).toBe(false)

    expect(inspectModelStructure(null)).toEqual({
      nodeNames: [],
      materialNames: [],
    })

    const root = new THREE.Group()
    root.name = 'RootModel'
    const fxGroup = new THREE.Group()
    fxGroup.name = 'model-effect-runtime-test'
    root.add(fxGroup)

    const matZ = new THREE.MeshStandardMaterial({ name: 'MatZ' })
    const matA = new THREE.MeshBasicMaterial({ name: ' MatA ' })
    const matUnnamed = new THREE.MeshBasicMaterial({ name: '   ' })
    const multiMesh = new THREE.Mesh(new THREE.BoxGeometry(), [
      matZ,
      matA,
      matUnnamed,
    ])
    multiMesh.name = 'BNode'
    const singleMesh = new THREE.Mesh(new THREE.BoxGeometry(), matZ)
    singleMesh.name = 'ANode'
    const unnamedMesh = new THREE.Mesh(new THREE.BoxGeometry(), matA)
    root.add(multiMesh, singleMesh, unnamedMesh)

    const snap = inspectModelStructure(root)
    expect(snap.nodeNames).toEqual(['ANode', 'BNode', 'RootModel'])
    expect(snap.materialNames).toEqual(['MatA', 'MatZ'])
  })
})

/** 验证着色器插件的几何体构建、统一变量绑定与异常校验契约。 */
describe('shaderPluginRuntime 几何体构建、uniforms 绑定与异常校验', () => {
  const VERT =
    'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}'
  const FRAG = 'void main(){gl_FragColor=vec4(1.0);}'

  /**
   * 按指定着色器规格装载并挂载测试插件实例。
   * @param shaderSpec 着色器插件规格对象
   * @param config 插件运行配置
   * @param vars 变量键值映射
   */
  async function mountShaderWithSpec(
    shaderSpec: unknown,
    config: Readonly<Record<string, unknown>> = {},
    vars: Readonly<Record<string, number>> = {},
  ) {
    const root = new THREE.Group()
    const { ctx } = makePluginContext({
      root,
      config,
      readVar: (key) => vars[key] ?? 0,
      loadAssetText: (rel) => {
        if (rel === 'shader.json')
          return Promise.resolve(JSON.stringify(shaderSpec))
        if (rel === 'v.glsl') return Promise.resolve(VERT)
        return Promise.resolve(FRAG)
      },
    })
    const inst = await loadShaderPlugin(ctx, 'shader.json')
    await inst.mount(ctx)
    return { inst, ctx, root }
  }

  /** 验证拒绝非法着色器描述结构及缺失着色器路径。 */
  it('校验非法 shader.json 结构与缺失着色器路径', async () => {
    const nonObjCtx = makePluginContext({
      loadAssetText: () => Promise.resolve('[]'),
    }).ctx
    await expect(loadShaderPlugin(nonObjCtx, 'shader.json')).rejects.toThrow(
      'shader.json 必须是 JSON 对象',
    )

    const missingPathCtx = makePluginContext({
      loadAssetText: () =>
        Promise.resolve(
          JSON.stringify({ material: { vertexShader: 'v.glsl' } }),
        ),
    }).ctx
    await expect(
      loadShaderPlugin(missingPathCtx, 'shader.json'),
    ).rejects.toThrow('shader.json 缺少 vertexShader 或 fragmentShader 路径')
  })

  /** 验证全部白名单几何体类型均可正常构建及安全释放。 */
  it.each([
    [
      'box',
      {
        kind: 'box',
        size: [2, 3, 4],
        position: [1, 2, 3],
        rotation: [90, 0, 0],
      },
      THREE.BoxGeometry,
    ],
    [
      'cylinder-explicit',
      {
        kind: 'cylinder',
        radiusTop: 0.4,
        radiusBottom: 0.6,
        height: 2,
        openEnded: true,
      },
      THREE.CylinderGeometry,
    ],
    [
      'sphere',
      { kind: 'sphere', radius: 1.5, segments: 16 },
      THREE.SphereGeometry,
    ],
    ['plane', { kind: 'plane', size: [4, 2, 1] }, THREE.PlaneGeometry],
    [
      'ring-explicit',
      { kind: 'ring', innerRadius: 0.3, outerRadius: 0.9 },
      THREE.RingGeometry,
    ],
    ['ring-radius-fallback', { kind: 'ring', radius: 0.8 }, THREE.RingGeometry],
    ['torus', { kind: 'torus', radius: 1.2, tube: 0.1 }, THREE.TorusGeometry],
    ['cone', { kind: 'cone', radius: 0.7, height: 1.8 }, THREE.ConeGeometry],
    [
      'tube-points',
      {
        kind: 'tube',
        points: [
          [0, 0, 0],
          [1, 1, 0],
          [2, 0, 0],
        ],
        radius: 0.05,
      },
      THREE.TubeGeometry,
    ],
    [
      'tube-fallback',
      { kind: 'tube', points: [[0, 0, 0]] },
      THREE.TubeGeometry,
    ],
    ['unknown-fallback-box', { kind: 'prism' }, THREE.BoxGeometry],
  ] as const)(
    '构建白名单几何体：%s',
    async (_label, geometry, expectedCtor) => {
      const { inst, root } = await mountShaderWithSpec({
        geometry,
        material: {
          vertexShader: 'v.glsl',
          fragmentShader: 'f.glsl',
        },
      })
      const mesh = root.children[0]
      expect(mesh).toBeInstanceOf(THREE.Mesh)
      if (mesh instanceof THREE.Mesh) {
        expect(mesh.geometry).toBeInstanceOf(expectedCtor)
      }
      inst.dispose?.(makePluginContext().ctx)
      inst.dispose?.(makePluginContext().ctx)
    },
  )

  /**
   * 断言并提取根节点首个子网格的着色器材质。
   * @param root 插件宿主根节点
   */
  function expectShaderMaterial(root: THREE.Group): THREE.ShaderMaterial {
    const mesh = root.children[0]
    expect(mesh).toBeInstanceOf(THREE.Mesh)
    if (!(mesh instanceof THREE.Mesh)) {
      throw new Error('expected THREE.Mesh')
    }
    expect(mesh.material).toBeInstanceOf(THREE.ShaderMaterial)
    if (!(mesh.material instanceof THREE.ShaderMaterial)) {
      throw new Error('expected THREE.ShaderMaterial')
    }
    return mesh.material
  }

  /**
   * 断言值为颜色实例并校验十六进制色值。
   * @param value 待校验的值
   * @param expectedHex 期望的十六进制颜色字符串
   */
  function expectColorHex(value: unknown, expectedHex: string): void {
    expect(value).toBeInstanceOf(THREE.Color)
    if (value instanceof THREE.Color) {
      expect(value.getHexString()).toBe(expectedHex)
    }
  }

  /**
   * 断言值为向量实例并校验分量数组。
   * @param value 待校验的值
   * @param expected 期望的向量分量数组
   */
  function expectVecArray(value: unknown, expected: readonly number[]): void {
    if (value instanceof THREE.Vector2 || value instanceof THREE.Vector3) {
      expect(value.toArray()).toEqual(expected)
      return
    }
    expect.unreachable('expected Vector2 or Vector3')
  }

  /**
   * 读取并断言着色器材质上的统一变量取值。
   * @param mat 目标着色器材质
   * @param name 变量名称
   */
  function readUniform(mat: THREE.ShaderMaterial, name: string): unknown {
    const entry = mat.uniforms[name]
    expect(entry).toBeDefined()
    return entry?.value
  }

  /** 验证材质混合渲染选项、全部统一变量类型及异常取值容错。 */
  it('覆盖 blending/side/depthWrite/transparent 与全部 uniform 类型及容错路径', async () => {
    const { inst, ctx, root } = await mountShaderWithSpec(
      {
        geometry: {
          position: '$config.pos',
          size: [1, Number.NaN],
        },
        material: {
          vertexShader: 'v.glsl',
          fragmentShader: 'f.glsl',
          transparent: false,
          depthWrite: true,
          blending: 'additive',
          side: 'front',
        },
        uniforms: {
          badEntry: 'ignored',
          uColor: {
            type: 'color',
            source: '$config.color',
            default: '#112233',
          },
          uColorBad: { type: 'color', source: '$config.missing', default: 123 },
          uVec2: { type: 'vec2', source: '$config.v2', default: [1, 2] },
          uVec2NonArray: {
            type: 'vec2',
            source: '$config.notArr',
            default: 'bad',
          },
          uVec3: { type: 'vec3', source: '$config.v3', default: [1, 2, 3] },
          uVec3Short: { type: 'vec3', source: '$config.shortV3' },
          uBool: { type: 'bool', source: '$config.flag', default: false },
          uInt: { type: 'int', source: '$config.count', default: 2.6 },
          uFloatVar: { type: 'float', source: '$var.speedKey' },
          uFloatDirect: { type: 'float', source: '$var.rawTemp' },
          uFallbackType: { type: 'mystery', default: 7.5 },
          uInvalidFloat: { type: 'float', source: '$config.nanVal' },
        },
      },
      {
        pos: [2, 3, 4],
        color: '#ff00aa',
        v2: [3.5, 'not-a-number'],
        v3: [1, 2, Number.POSITIVE_INFINITY],
        shortV3: [1, 2],
        flag: true,
        speedKey: 'actualFan',
        nanVal: Number.NaN,
      },
      { actualFan: 42, rawTemp: 19 },
    )

    const mat = expectShaderMaterial(root)
    expect(root.children[0]?.position.toArray()).toEqual([2, 3, 4])
    expect(mat.transparent).toBe(false)
    expect(mat.depthWrite).toBe(true)
    expect(mat.blending).toBe(THREE.AdditiveBlending)
    expect(mat.side).toBe(THREE.FrontSide)
    expectColorHex(readUniform(mat, 'uColor'), 'ff00aa')
    expectColorHex(readUniform(mat, 'uColorBad'), '00d2ff')
    expectVecArray(readUniform(mat, 'uVec2'), [3.5, 0])
    expectVecArray(readUniform(mat, 'uVec3'), [1, 2, 0])
    expect(readUniform(mat, 'uBool')).toBe(true)
    expect(readUniform(mat, 'uInt')).toBe(3)
    expect(readUniform(mat, 'uFloatVar')).toBe(42)
    expect(readUniform(mat, 'uFloatDirect')).toBe(19)
    expect(readUniform(mat, 'uFallbackType')).toBe(7.5)
    expect(readUniform(mat, 'uInvalidFloat')).toBe(0)

    inst.update?.(
      ctx,
      makeFrame({
        dt: 0.02,
        elapsed: 5,
        worldScale: 2,
        motionScale: 0.5,
        readVar: (k) => (k === 'actualFan' ? 88 : 11),
      }),
    )
    expect(readUniform(mat, 'uTime')).toBe(5)
    expect(readUniform(mat, 'uDelta')).toBe(0.02)
    expect(readUniform(mat, 'uWorldScale')).toBe(2)
    expect(readUniform(mat, 'uMotionScale')).toBe(0.5)
    expect(readUniform(mat, 'uFloatVar')).toBe(88)
    inst.dispose?.(ctx)
  })

  /** 验证背面剔除与缺省统一变量集合的材质配置。 */
  it('校验 side=back 与空 uniforms 材质分支', async () => {
    const backRes = await mountShaderWithSpec({
      material: {
        vertexShader: 'v.glsl',
        fragmentShader: 'f.glsl',
        side: 'back',
      },
    })
    const mat = expectShaderMaterial(backRes.root)
    expect(mat.side).toBe(THREE.BackSide)
    backRes.inst.dispose?.(backRes.ctx)
  })
})

/** 验证 v2 插件包解析、内置图层解析与边界收窄规则。 */
describe('schema v2 插件解析、内置单图层解析与边界收窄', () => {
  /** 验证 v2 插件列表、文件清单、运行模式与非法条目过滤逻辑。 */
  it('解析 v2 plugins（含 files、baseUrl、runtime/source 变体与非法条目过滤）', () => {
    expect(() => parseModelEffectPackage(null)).toThrow(
      '特效文件必须是 JSON 对象',
    )
    expect(() => parseModelEffectPackage({ schemaVersion: 3 })).toThrow(
      '不支持的特效包版本号',
    )

    const pkg = parseModelEffectPackage({
      schemaVersion: 2,
      coordTransform: { position: [1, 2], rotation: 'bad', scale: -5 },
      variables: [
        null,
        { key: '' },
        {
          key: 'mode',
          kind: 'enum',
          defaultValue: true,
          min: 0,
          max: 3,
          step: 1,
        },
        { key: 'flag', kind: 'boolean', defaultValue: false },
      ],
      themes: [
        null,
        { key: '' },
        {
          key: 'clean',
          materialOverrides: {
            '': { color: '#fff' },
            BadEntry: 'ignore',
            Body: { metalness: 0.5 },
          },
        },
      ],
      xray: { shellNodeNames: [] },
      layers: [
        null,
        { key: '' },
        { key: 'unknown', kind: 'mystery' },
        {
          key: 'af',
          kind: 'airflow',
          streamlines: [
            { points: [[0, 0, 0]], branch: 'exhaust' },
            {
              points: [
                [0, 0, 0],
                [1, 0, 0],
              ],
              branch: 'exhaust',
            },
          ],
          swirlZones: [null, { xMin: 0, xMax: 1 }],
          chevrons: [
            {
              points: [
                [0, 0, 0],
                [1, 0, 0],
              ],
              colorMode: 'cool',
              branch: 'return',
            },
            {
              points: [
                [0, 0, 0],
                [1, 0, 0],
              ],
              colorMode: 'heat',
              branch: 'fresh',
            },
            {
              points: [
                [0, 0, 0],
                [1, 0, 0],
              ],
              colorMode: 'outlet',
              branch: 'exhaust',
            },
            { points: [[0, 0, 0]] },
          ],
        },
        {
          key: 'th',
          kind: 'thermal',
          chambers: [
            { key: '' },
            {
              key: 'heat',
              flowDir: 1,
              curtains: [{ size: 'bad' }],
              emissiveMaterials: [{ materialName: '' }, { materialName: 'M1' }],
            },
          ],
          pipes: [{ key: 'empty', paths: [] }],
        },
        {
          key: 'mc',
          kind: 'mechanics',
          rotors: [
            { nodeName: '' },
            { nodeName: 'R1', axis: 'x', direction: 1 },
            { nodeName: 'R2', axis: 'y', direction: -1 },
          ],
          vibrators: [{ nodeName: '' }],
          belts: [{ paths: [] }],
          edgeLeds: { paths: [] },
        },
        {
          key: 'hf',
          kind: 'holoFloor',
          center: 'bad',
        },
      ],
      cameraPresets: [null, { key: '' }],
      scenarios: [
        null,
        { key: '' },
        {
          key: 's1',
          all: [null, { var: '' }, { var: 'x', op: 'lt', value: 5 }],
          any: [{ var: 'y', op: 'gt', value: 1 }],
          layerOverrides: { '': true, af: 'nope', th: false },
        },
      ],
      plugins: [
        null,
        { key: '', pluginSlug: 'a' },
        { key: 'p1', pluginSlug: '' },
        {
          key: 'shader1',
          pluginId: 'pid-1',
          pluginSlug: 'custom.wave',
          pluginVersion: '1.2.0',
          runtime: 'shader',
          entryFile: 'shader.json',
          source: 'uploaded',
          defaultEnabled: false,
          config: 'not-record',
          baseUrl: '/api/draft/',
          files: [
            null,
            { path: '' },
            {
              path: 'shader.json',
              sha256: 'abc',
              contentType: 'application/json',
            },
            { path: 'v.glsl', sha256: 'def' },
          ],
        },
        {
          key: 'esm1',
          pluginSlug: 'custom.esm',
          runtime: 'esm',
          source: 'other',
          config: { k: 1 },
          files: 'not-array',
        },
      ],
    })

    expect(pkg.schemaVersion).toBe(2)
    expect(pkg.coordTransform).toEqual({
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
    })
    expect(pkg.xray).toBeNull()
    expect(pkg.variables).toHaveLength(2)
    expect(pkg.variables[0]?.defaultValue).toBe(1)
    expect(pkg.layers).toHaveLength(4)
    expect(pkg.plugins).toHaveLength(2)
    expect(pkg.plugins[0]).toMatchObject({
      key: 'shader1',
      label: 'custom.wave',
      runtime: 'shader',
      source: 'uploaded',
      defaultEnabled: false,
      config: {},
      baseUrl: '/api/draft/',
      files: [
        { path: 'shader.json', sha256: 'abc', contentType: 'application/json' },
        { path: 'v.glsl', sha256: 'def' },
      ],
    })
    expect(pkg.plugins[1]).toMatchObject({
      key: 'esm1',
      runtime: 'esm',
      source: 'builtin',
      defaultEnabled: true,
      config: { k: 1 },
      files: [],
    })
    expect(pkg.plugins[1]?.baseUrl).toBeUndefined()
  })

  /** 验证内置图层解析与透视配置解析覆盖全部目标类型与空值。 */
  it('parseBuiltinLayerSpec 与 parseEffectXraySpec 解析全部目标类型与空值', () => {
    expect(parseBuiltinLayerSpec('airflow', 'k1', {}).kind).toBe('airflow')
    expect(parseBuiltinLayerSpec('thermal', 'k2', {}).kind).toBe('thermal')
    expect(parseBuiltinLayerSpec('mechanics', 'k3', {}).kind).toBe('mechanics')
    expect(parseBuiltinLayerSpec('holoFloor', 'k4', {}).kind).toBe('holoFloor')

    expect(parseEffectXraySpec(null)).toBeNull()
    expect(parseEffectXraySpec({ shellNodeNames: ['Shell'] })).toMatchObject({
      shellNodeNames: ['Shell'],
      shellOpacity: 0.16,
    })
  })
})
