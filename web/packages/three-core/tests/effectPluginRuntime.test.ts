/**
 * @fileoverview 三维特效插件运行时集成单元测试：宿主 URL 解析、ModelEffectHost 内存定义装载、
 * PluginInstanceRunner 全生命周期、自动坐标拟合、试演舞台与 v2 组合运行时。
 */
import { normalizeModelEffect } from '@dt/twin-config'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  configureTwinModelHost,
  resetTwinModelHost,
  resolveTwinEffectPluginFileUrl,
  resolveTwinModelEffectUrl,
} from '../src/host'
import { ModelEffectHost } from '../src/modelEffects/effectHost'
import { wrapWithCircuitBreaker } from '../src/modelEffects/esmPluginRuntime'
import {
  captureSnapshotDataUrl,
  computeAnchorCoordTransform,
  type EffectAnchorPreset,
} from '../src/index'
import {
  PluginInstanceRunner,
  SinglePluginPreviewHost,
  buildPreviewStageModel,
  computeAutoCoordTransform,
} from '../src/modelEffects/pluginRunner'
import { createSceneCore, disposeScene } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'
import {
  ResourceTracker,
  SAFE_THREE_API,
  inspectModelStructure,
  type EffectFrameState,
  type EffectPluginContext,
  type EffectPluginDiagnostic,
  type EffectPluginInstanceSpec,
} from '../src/modelEffects/pluginTypes'
import { ModelEffectRuntime } from '../src/modelEffects/runtime'
import { parseModelEffectPackage } from '../src/modelEffects/schema'
import { useModelEffect } from '../src/modelEffects/useModelEffect'

function createDeferred<T>(): {
  promise: Promise<T>
  resolve: (value: T) => void
  reject: (reason?: unknown) => void
} {
  let resolveFn: (value: T) => void = () => undefined
  let rejectFn: (reason?: unknown) => void = () => undefined
  const promise = new Promise<T>((resolve, reject) => {
    resolveFn = resolve
    rejectFn = reject
  })
  return { promise, resolve: resolveFn, reject: rejectFn }
}

function makeSampleModel(): THREE.Group {
  const root = new THREE.Group()
  const mat = new THREE.MeshStandardMaterial({ name: 'TankMetal' })
  const basic = new THREE.MeshBasicMaterial({ name: 'TankMetal' })
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), [mat, basic, mat])
  mesh.name = 'TankShell'
  const second = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)
  second.name = 'TankCore'
  const helperGroup = new THREE.Group()
  helperGroup.name = 'HelperGroup'
  root.add(mesh, second, helperGroup)
  return root
}

function makeFakeContext(root: THREE.Group): EffectPluginContext {
  const tracker = new ResourceTracker()
  return {
    THREE: SAFE_THREE_API,
    root,
    modelRoot: root,
    config: {},
    worldScale: 1,
    readVar: () => 0,
    findNode: () => null,
    findMaterials: () => [],
    track: (res) => tracker.track(res),
    loadAssetText: () => Promise.resolve(''),
    loadAssetBlobUrl: () => Promise.resolve(''),
  }
}

function makeFrame(
  overrides: Partial<EffectFrameState> = {},
): EffectFrameState {
  return {
    dt: 0.016,
    elapsed: 1,
    worldScale: 1,
    motionScale: 1,
    readVar: () => 40,
    ...overrides,
  }
}

function makeSpec(
  overrides: Partial<EffectPluginInstanceSpec> = {},
): EffectPluginInstanceSpec {
  return {
    key: 'fx',
    label: '特效',
    pluginId: '0192f0aa-0000-7000-8000-000000000010',
    pluginSlug: 'custom.plugin',
    pluginVersion: '1.0.0',
    runtime: 'shader',
    entryFile: 'shader.json',
    checksum: '',
    source: 'uploaded',
    defaultEnabled: true,
    config: {},
    files: [],
    baseUrl: '/api/v1/platform/effect-plugins/p1/versions/1.0.0/files/',
    ...overrides,
  }
}

function stubEsmImportFromSource(source: string): void {
  const dataUrl = `data:text/javascript;charset=utf-8,${encodeURIComponent(source)}`
  vi.spyOn(URL, 'createObjectURL').mockReturnValue(dataUrl)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined)
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve()
  }
}

afterEach(() => {
  resetTwinModelHost()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('特效插件宿主地址解析与模型扫描', () => {
  it('resolveTwinModelEffectUrl 与 resolveTwinEffectPluginFileUrl 在缺参或未配置宿主时返回空串，注入后返回去空白路径', () => {
    // 未配置宿主
    expect(resolveTwinModelEffectUrl('asset:a', 'fx-1')).toBe('')
    expect(resolveTwinEffectPluginFileUrl('id', '1.0.0', 'entry.mjs')).toBe('')

    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveModelEffectUrl: (ref, fx) => ` /oss/models/${ref}/effects/${fx} `,
      resolveEffectPluginFileUrl: (id, ver, rel) =>
        ` /oss/effect-plugins/${id}/${ver}/${rel} `,
    })

    // 任一入参为空白时直接返回空串
    expect(resolveTwinModelEffectUrl('   ', 'fx-1')).toBe('')
    expect(resolveTwinModelEffectUrl('asset:a', '  ')).toBe('')
    expect(resolveTwinModelEffectUrl(' asset:a ', ' fx-1 ')).toBe(
      '/oss/models/asset:a/effects/fx-1',
    )

    expect(resolveTwinEffectPluginFileUrl(' ', '1.0.0', 'a.js')).toBe('')
    expect(resolveTwinEffectPluginFileUrl('id', ' ', 'a.js')).toBe('')
    expect(resolveTwinEffectPluginFileUrl('id', '1.0.0', ' ')).toBe('')
    expect(
      resolveTwinEffectPluginFileUrl(' abc ', ' 1.0.0 ', ' shader.json '),
    ).toBe('/oss/effect-plugins/abc/1.0.0/shader.json')
  })

  it('inspectModelStructure 抽取命名节点与标准材质列表', () => {
    const model = makeSampleModel()
    const snap = inspectModelStructure(model)
    expect(snap.nodeNames).toContain('TankShell')
    expect(snap.materialNames).toContain('TankMetal')
  })
})

describe('v2 模型特效组合运行与 useModelEffect 适配', () => {
  it('parseModelEffectPackage 同时支持 v1 与 v2', () => {
    const v1 = parseModelEffectPackage({ schemaVersion: 1, name: 'AHU' })
    expect(v1.schemaVersion).toBe(1)
    expect(v1.plugins).toEqual([])

    const v2 = parseModelEffectPackage({
      schemaVersion: 2,
      name: '组合特效',
      plugins: [
        {
          key: 'floor',
          label: '底座',
          pluginId: '0192f0aa-0000-7000-8000-000000000001',
          pluginSlug: 'builtin.holo-floor',
          pluginVersion: '1.0.0',
          runtime: 'declarative',
          entryFile: 'builtin:holoFloor',
          source: 'builtin',
          defaultEnabled: true,
          config: { width: 8, depth: 3 },
        },
      ],
    })
    expect(v2.schemaVersion).toBe(2)
    expect(v2.plugins).toHaveLength(1)
    expect(v2.plugins[0]?.pluginSlug).toBe('builtin.holo-floor')
  })

  it('ModelEffectRuntime 在 v2 下挂载多类插件、透传变量与世界缩放、响应显隐并干净卸载', async () => {
    const files: Record<string, string> = {
      'shader.json': JSON.stringify({
        geometry: { kind: 'box' },
        material: { vertexShader: 'v.glsl', fragmentShader: 'f.glsl' },
        uniforms: { uFreq: { type: 'float', source: '$var.fanFrequency' } },
      }),
      'v.glsl':
        'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      'f.glsl': 'void main(){gl_FragColor=vec4(1.0);}',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        const url = String(input)
        const hit = Object.entries(files).find(([p]) => url.endsWith(p))
        return Promise.resolve(
          hit !== undefined
            ? new Response(hit[1], { status: 200 })
            : new Response('missing', { status: 404 }),
        )
      }),
    )

    const model = makeSampleModel()
    const pkg = parseModelEffectPackage({
      schemaVersion: 2,
      name: 'v2-test',
      variables: [{ key: 'fanFrequency', label: '频率', defaultValue: 40 }],
      scenarios: [
        {
          key: 'running',
          label: '运行中',
          color: '#00ffaa',
          all: [{ var: 'fanFrequency', op: 'gte', value: 10 }],
          layerOverrides: { mech: true },
        },
      ],
      plugins: [
        {
          key: 'mech',
          label: '机械信标',
          pluginSlug: 'builtin.mechanics',
          pluginVersion: '1.0.0',
          runtime: 'declarative',
          entryFile: 'builtin:mechanics',
          source: 'builtin',
          defaultEnabled: true,
          config: { beaconTower: [0, 2, 0] },
        },
        {
          key: 'wave',
          label: '波纹',
          pluginId: '0192f0aa-0000-7000-8000-000000000011',
          pluginSlug: 'custom.wave',
          pluginVersion: '1.0.0',
          runtime: 'shader',
          entryFile: 'shader.json',
          source: 'uploaded',
          defaultEnabled: true,
          baseUrl: '/files/',
          config: {},
        },
      ],
    })
    const runtime = new ModelEffectRuntime(pkg, model)
    await vi.waitFor(() =>
      expect(runtime.pluginDiagnostics().map((d) => d.status)).toEqual([
        'active',
        'active',
      ]),
    )
    // 首次 update 在 applyState 之前自动匹配默认变量对应的工况
    runtime.update(0.016)
    expect(runtime.activeScenario()?.key).toBe('running')

    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0192f0aa-0000-7000-8000-000000000020',
      layerOverrides: { mech: false },
    })
    runtime.applyState(cfg, { fanFrequency: 55 })
    expect(runtime.pluginDiagnostics()[0]?.status).toBe('disabled')
    expect(runtime.pluginDiagnostics()[1]?.status).toBe('active')

    runtime.update(0.016)
    runtime.dispose()
    expect(runtime.group.parent).toBeNull()
  })

  it('useModelEffect 在 v2 包下将 plugins 暴露为快捷图层开关项', async () => {
    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveModelEffectUrl: (_ref, id) => `/oss/effects/${id}.json`,
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({
              schemaVersion: 2,
              name: 'v2-dock',
              plugins: [
                {
                  key: 'floor',
                  label: '全息底座',
                  pluginSlug: 'builtin.holo-floor',
                  entryFile: 'builtin:holoFloor',
                  defaultEnabled: true,
                },
              ],
            }),
            { status: 200 },
          ),
        ),
      ),
    )
    const root = makeSampleModel()
    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0192f0aa-0000-7000-8000-000000000030',
      showControls: true,
    })
    const ctl = useModelEffect({
      root: () => root,
      asset: () => 'asset:0192f0aa-0000-7000-8000-000000000031',
      config: () => cfg,
      values: () => undefined,
    })
    ctl.sync()
    await vi.waitFor(() => expect(ctl.dock.layers.value).toHaveLength(1))
    expect(ctl.dock.layers.value[0]).toMatchObject({
      key: 'floor',
      label: '全息底座',
      enabled: true,
    })
    ctl.dock.toggleLayer('floor')
    expect(ctl.dock.layers.value[0]?.enabled).toBe(false)
    ctl.dispose()
  })

  it('v2 内置透视插件关闭开关时真正还原外壳原始材质，再次开启重新透明化', async () => {
    const root = makeSampleModel()
    const shell = root.getObjectByName('TankShell') as THREE.Mesh
    const mats = shell.material as THREE.Material[]
    const stdMat = mats[0] as THREE.MeshStandardMaterial
    expect(stdMat.transparent).toBe(false)
    expect(stdMat.opacity).toBe(1)

    const pkg = parseModelEffectPackage({
      schemaVersion: 2,
      name: 'v2-xray-toggle',
      plugins: [
        {
          key: 'xraySlot',
          label: '外壳透视',
          pluginSlug: 'builtin.material-theme-xray',
          entryFile: 'builtin:xray',
          defaultEnabled: true,
          config: { shellNodeNames: ['TankShell'], shellOpacity: 0.2 },
        },
      ],
    })
    const runtime = new ModelEffectRuntime(pkg, root)
    await vi.waitFor(() =>
      expect(runtime.pluginDiagnostics()[0]?.status).toBe('active'),
    )
    expect(stdMat.transparent).toBe(true)
    expect(stdMat.opacity).toBeCloseTo(0.2)
    const wireframe = shell.getObjectByName('effect-xray-wireframe-TankShell')
    expect(wireframe?.visible).toBe(true)

    // 关闭透视插件开关 -> 原始材质属性与线框可见性被还原
    runtime.applyState(
      normalizeModelEffect({
        enabled: true,
        effectId: 'e1',
        layerOverrides: { xraySlot: false },
      }),
      undefined,
    )
    expect(stdMat.transparent).toBe(false)
    expect(stdMat.opacity).toBe(1)
    expect(wireframe?.visible).toBe(false)

    // 重新开启 -> 再次应用透视材质与线框
    runtime.applyState(
      normalizeModelEffect({
        enabled: true,
        effectId: 'e1',
        layerOverrides: { xraySlot: true },
      }),
      undefined,
    )
    expect(stdMat.transparent).toBe(true)
    expect(stdMat.opacity).toBeCloseTo(0.2)
    expect(wireframe?.visible).toBe(true)

    runtime.dispose()
    expect(stdMat.transparent).toBe(false)
    expect(stdMat.opacity).toBe(1)
    expect(
      shell.getObjectByName('effect-xray-wireframe-TankShell'),
    ).toBeUndefined()
  })
})

describe('ModelEffectHost 内存定义装载与竞态防护', () => {
  it('loadFromDefinition 处理空模型根、合法定义装载、取消在途 fetch 以及乱序竞态', async () => {
    const pkgEvents: Array<string | null> = []
    const host = new ModelEffectHost((pkg) => pkgEvents.push(pkg?.name ?? null))
    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0192f0aa-0000-7000-8000-000000000040',
    })

    // 1. modelRoot 为 null 时直接清空并返回
    await host.loadFromDefinition(null, { schemaVersion: 1, name: 'noop' }, cfg)
    expect(host.currentPackage()).toBeNull()

    // 2. 在途 fetch 被 loadFromDefinition 中止并替换
    const root = makeSampleModel()
    const pendingFetch = createDeferred<Response>()
    let aborted = false
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          aborted = true
        })
        return pendingFetch.promise
      }),
    )
    host.loadFromUrl(root, '/oss/slow.json', cfg)
    await host.loadFromDefinition(
      root,
      {
        schemaVersion: 2,
        name: '编辑器内联预览',
        plugins: [
          {
            key: 'floor',
            label: '底座',
            pluginSlug: 'builtin.holo-floor',
            entryFile: 'builtin:holoFloor',
          },
        ],
      },
      cfg,
      { xray: false },
    )
    expect(aborted).toBe(true)
    expect(host.currentPackage()?.name).toBe('编辑器内联预览')
    // 先前的慢 fetch 拒绝时不会清掉新装载的包
    pendingFetch.reject(new Error('aborted'))
    await flushMicrotasks()
    expect(host.currentPackage()?.name).toBe('编辑器内联预览')

    // 3. 并发调用 loadFromDefinition 后立刻 clear()，过期的异步调用被丢弃
    const racePromise = host.loadFromDefinition(
      root,
      { schemaVersion: 1, name: '迟到内联包' },
      cfg,
    )
    host.clear()
    await racePromise
    expect(host.currentPackage()).toBeNull()

    // 4. 在未同步过配置时调用 setValues 安全空转
    const idleHost = new ModelEffectHost()
    idleHost.setValues({ fanFrequency: 30 })
    expect(idleHost.currentPackage()).toBeNull()

    host.dispose()
    idleHost.dispose()
    expect(pkgEvents).toContain('编辑器内联预览')
  })
})

describe('PluginInstanceRunner 全生命周期与上下文能力', () => {
  it('加载 ESM 插件时暴露完整 ctx 能力，响应热更新、显隐切换与熔断器错误回调', async () => {
    const esmSource = `
      export default function() {
        return {
          shouldCrash: false,
          mount(ctx) {
            const node = ctx.findNode('TankShell');
            const missing = ctx.findNode('   ');
            const mats = ctx.findMaterials('TankMetal');
            const noMats = ctx.findMaterials('  ');
            const tracked = ctx.track({ dispose() { ctx.root.userData.trackedDisposed = true; } });
            ctx.root.userData.meta = {
              foundNode: node ? node.name : null,
              missingNode: missing,
              matCount: mats.length,
              emptyMatCount: noMats.length,
              worldScale: ctx.worldScale,
              initialFreq: ctx.readVar('freq'),
              hasTracked: Boolean(tracked),
              cfgVal: ctx.config.tag ?? '',
            };
            return ctx.loadAssetBlobUrl('tex/mask.png').then((url) => {
              ctx.root.userData.blobUrl = url;
            });
          },
          applyConfig(ctx, next) {
            ctx.root.userData.appliedTag = ctx.config.tag;
            this.shouldCrash = Boolean(next.crash);
          },
          update(_ctx, _frame) {
            if (this.shouldCrash) throw new Error('runtime frame crash');
          },
          dispose(ctx) {
            ctx.root.userData.disposed = true;
          },
        };
      }
    `
    stubEsmImportFromSource(esmSource)
    const fetchMock = vi.fn((input: string | URL) => {
      const url = String(input)
      if (url.endsWith('entry.mjs')) {
        return Promise.resolve(new Response(esmSource, { status: 200 }))
      }
      return Promise.resolve(
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/png' },
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    const model = makeSampleModel()
    const history: EffectPluginDiagnostic[] = []
    const runner = new PluginInstanceRunner({
      spec: makeSpec({
        runtime: 'esm',
        entryFile: '',
        config: { tag: 'v1' },
      }),
      modelRoot: model,
      readVar: (k) => (k === 'freq' ? 48 : 0),
      getWorldScale: () => 2.5,
      fetchHeaders: { Authorization: 'Bearer abc' },
      onStatusChange: (d) => history.push(d),
    })

    // 挂载前 update / applyConfig 均安全空转，setVisible 不改 idle 状态
    runner.update(makeFrame())
    await runner.applyConfig({ tag: 'v1' })
    runner.setVisible(false)
    expect(runner.diagnostic().status).toBe('idle')
    runner.setVisible(true)

    await runner.mount()
    expect(runner.diagnostic().status).toBe('active')
    expect(runner.group.userData.meta).toEqual({
      foundNode: 'TankShell',
      missingNode: null,
      matCount: 1,
      emptyMatCount: 0,
      worldScale: 2.5,
      initialFreq: 48,
      hasTracked: true,
      cfgVal: 'v1',
    })
    expect(typeof runner.group.userData.blobUrl).toBe('string')
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('entry.mjs'),
      expect.objectContaining({ headers: { Authorization: 'Bearer abc' } }),
    )

    // 切换显隐在 active 与 disabled 间转换
    runner.setVisible(false)
    expect(runner.diagnostic().status).toBe('disabled')
    runner.update(makeFrame())
    runner.setVisible(true)
    expect(runner.diagnostic().status).toBe('active')

    // 热更新打开崩溃开关，连续 3 帧触发熔断 -> group 隐藏、状态 error
    await runner.applyConfig({ tag: 'v2', crash: true })
    expect(runner.group.userData.appliedTag).toBe('v2')
    runner.update(makeFrame())
    runner.update(makeFrame())
    runner.update(makeFrame())
    expect(runner.diagnostic()).toMatchObject({
      status: 'error',
      error: 'runtime frame crash',
    })
    expect(runner.group.visible).toBe(false)

    // 处于 error 状态时 setVisible 不会覆盖 error 状态
    runner.setVisible(true)
    expect(runner.diagnostic().status).toBe('error')

    runner.dispose()
    // 二次 dispose 安全幂等
    runner.dispose()
    expect(runner.group.userData.trackedDisposed).toBe(true)
    expect(history.some((d) => d.status === 'error')).toBe(true)
  })

  it('支持上传 declarative 模板默认入口、defaultEnabled=false 及 applyConfig 报错与恢复', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ targetKind: 'holoFloor', defaults: { width: 8 } }),
            { status: 200 },
          ),
        ),
      ),
    )
    const runner = new PluginInstanceRunner({
      spec: makeSpec({
        pluginSlug: 'custom.decl-template',
        runtime: 'declarative',
        entryFile: '',
        defaultEnabled: false,
      }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    await runner.mount()
    expect(runner.diagnostic().status).toBe('disabled')

    // applyConfig 抛出 Error 与非 Error 时落入 error 状态，随后成功调用恢复 disabled/active
    vi.spyOn(runner.group, 'add').mockImplementationOnce(() => {
      throw new Error('add failed')
    })
    await runner.applyConfig({ width: 10 })
    expect(runner.diagnostic()).toMatchObject({
      status: 'error',
      error: 'add failed',
    })

    await runner.applyConfig({ width: 12 })
    expect(runner.diagnostic().status).toBe('disabled')

    runner.setVisible(true)
    vi.spyOn(runner.group, 'add').mockImplementationOnce(() => {
      throw new Error('err-when-visible')
    })
    await runner.applyConfig({ width: 13 })
    expect(runner.diagnostic().status).toBe('error')
    await runner.applyConfig({ width: 14 })
    expect(runner.diagnostic().status).toBe('active')

    runner.dispose()
    // 已销毁后 mount 直接返回
    await runner.mount()
    expect(runner.diagnostic().status).toBe('active')
  })

  it('挂载中途 dispose 释放已解析实例、吞掉 dispose 异常且不覆盖已销毁状态', async () => {
    // 1. resolveRuntimeInstance 完成前 dispose
    const pendingShader = createDeferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => pendingShader.promise),
    )
    const runner1 = new PluginInstanceRunner({
      spec: makeSpec({ runtime: 'shader', entryFile: '' }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    const mount1 = runner1.mount()
    runner1.dispose()
    pendingShader.reject('aborted-string')
    await mount1
    expect(runner1.diagnostic().status).toBe('loading')

    // 2. resolve 完成后 dispose（触发第 187 行分支）
    const pendingDecl = createDeferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => pendingDecl.promise),
    )
    const runner2 = new PluginInstanceRunner({
      spec: makeSpec({
        pluginSlug: 'custom.decl',
        runtime: 'declarative',
        entryFile: 'template.json',
      }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    const mount2 = runner2.mount()
    runner2.dispose()
    pendingDecl.resolve(
      new Response(JSON.stringify({ targetKind: 'holoFloor' }), {
        status: 200,
      }),
    )
    await mount2
    expect(runner2.group.children).toHaveLength(0)

    // 3. inst.mount(ctx) 挂起期间 dispose（触发第 189 行分支）与非 Error 抛错
    const asyncEsmSrc = `
      export default () => ({
        mount(ctx) {
          return new Promise((resolve) => {
            ctx.root.userData.finishMount = resolve;
          });
        },
        dispose(ctx) {
          ctx.root.userData.disposedAfterMount = true;
          throw new Error('dispose error ignored');
        },
      });
    `
    stubEsmImportFromSource(asyncEsmSrc)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(asyncEsmSrc, { status: 200 }))),
    )
    const runner3 = new PluginInstanceRunner({
      spec: makeSpec({ runtime: 'esm', entryFile: 'entry.mjs' }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    const mount3 = runner3.mount()
    await vi.waitFor(() =>
      expect(typeof runner3.group.userData.finishMount).toBe('function'),
    )
    runner3.dispose()
    const finishMount = runner3.group.userData.finishMount
    if (typeof finishMount === 'function') {
      ;(finishMount as () => void)()
    }
    await mount3
    expect(runner3.group.userData.disposedAfterMount).toBe(true)

    // 4. 挂载直接抛非 Error 字符串时正确记录 String(err)
    const rejectedFetch = createDeferred<Response>()
    rejectedFetch.reject('network-string-error')
    vi.stubGlobal(
      'fetch',
      vi.fn(() => rejectedFetch.promise),
    )
    const runner4 = new PluginInstanceRunner({
      spec: makeSpec({ runtime: 'shader', entryFile: 'shader.json' }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    await runner4.mount()
    expect(runner4.diagnostic()).toMatchObject({
      status: 'error',
      error: 'network-string-error',
    })
    runner4.dispose()
  })
})

describe('锚点预设坐标、就地运行态热更新与 16:9 封面截图', () => {
  it('computeAnchorCoordTransform 支持四个锚点预设、保留有效缩放并安全处理空/退化包围盒', () => {
    const empty = new THREE.Group()
    expect(computeAnchorCoordTransform(empty, 'center')).toEqual({
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
    })

    // 含 NaN 顶点的退化包围盒回退恒等变换
    const nanGeom = new THREE.BufferGeometry()
    nanGeom.setAttribute(
      'position',
      new THREE.BufferAttribute(new Float32Array([Number.NaN, 0, 0]), 3),
    )
    const nanGroup = new THREE.Group()
    nanGroup.add(new THREE.Mesh(nanGeom, new THREE.MeshBasicMaterial()))
    expect(computeAnchorCoordTransform(nanGroup, 'top')).toEqual({
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
    })

    const meterRoot = new THREE.Group()
    const meterMesh = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshBasicMaterial(),
    )
    meterMesh.position.set(1, 1, -0.5)
    meterRoot.add(meterMesh)

    const cases: ReadonlyArray<
      readonly [EffectAnchorPreset, readonly [number, number, number]]
    > = [
      ['bottom', [1, 0, -0.5]],
      ['center', [1, 1, -0.5]],
      ['top', [1, 2, -0.5]],
      ['front', [1, 1, 0.8]],
    ]
    for (const [preset, expectedPos] of cases) {
      expect(computeAnchorCoordTransform(meterRoot, preset, 2.5)).toEqual({
        position: expectedPos,
        rotation: [0, 0, 0],
        scale: 2.5,
      })
    }

    // 非法或缺失 currentScale 时回退 computeAutoCoordTransform 的自动缩放
    const cmRoot = new THREE.Group()
    const cmMesh = new THREE.Mesh(
      new THREE.BoxGeometry(240, 240, 240),
      new THREE.MeshBasicMaterial(),
    )
    cmMesh.position.set(0, 120, 0)
    cmRoot.add(cmMesh)
    expect(computeAnchorCoordTransform(cmRoot, 'center').scale).toBe(100)
    expect(computeAnchorCoordTransform(cmRoot, 'bottom', 0).scale).toBe(100)
    expect(computeAnchorCoordTransform(cmRoot, 'top', -2).scale).toBe(100)
    expect(computeAnchorCoordTransform(cmRoot, 'front', Number.NaN).scale).toBe(
      100,
    )
  })

  it('SinglePluginPreviewHost.setCoordTransform 挂载前安全空转，挂载后就地更新且不重建插件', async () => {
    const esmSource = `
      export default function() {
        return {
          mount(ctx) {
            ctx.root.userData.mountCount = (ctx.root.userData.mountCount ?? 0) + 1;
          },
        };
      }
    `
    stubEsmImportFromSource(esmSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(esmSource, { status: 200 }))),
    )

    const host = new SinglePluginPreviewHost()
    host.setCoordTransform({
      position: [1, 2, 3],
      rotation: [0, 45, 0],
      scale: 2,
    })

    const stage = makeSampleModel()
    await host.mount(
      stage,
      makeSpec({ key: 'single', runtime: 'esm', entryFile: 'entry.mjs' }),
      {},
    )
    const group = stage.getObjectByName('effect-plugin-single')
    expect(group?.userData.mountCount).toBe(1)

    host.setCoordTransform({
      position: [3, 4, 5],
      rotation: [0, 90, 0],
      scale: 1.75,
    })
    expect(group?.position.toArray()).toEqual([3, 4, 5])
    expect(group?.rotation.y).toBeCloseTo(Math.PI / 2)
    expect(group?.scale.x).toBe(1.75)
    expect(group?.userData.mountCount).toBe(1)
    host.dispose()
  })

  it('ModelEffectRuntime 与 ModelEffectHost 支持就地改坐标、热改槽位配置、切换显隐及无效定义拦截', async () => {
    const esmSource = `
      export default function() {
        return {
          mount(ctx) {
            ctx.root.userData.mountCount = (ctx.root.userData.mountCount ?? 0) + 1;
            ctx.root.userData.color = ctx.config.color ?? 'init';
          },
          applyConfig(ctx, next) {
            ctx.root.userData.color = next.color;
          },
        };
      }
    `
    stubEsmImportFromSource(esmSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(esmSource, { status: 200 }))),
    )

    const errors: Array<string | null> = []
    const host = new ModelEffectHost(undefined, undefined, {
      onError: (msg) => errors.push(msg),
    })
    const cfg = normalizeModelEffect({ enabled: true, effectId: 'fx-inline' })

    // 未挂载时安全返回 false / 空转
    host.setCoordTransform({
      position: [1, 1, 1],
      rotation: [0, 0, 0],
      scale: 2,
    })
    expect(host.applySlotConfig('slotA', { color: 'red' })).toBe(false)
    expect(host.setSlotVisible('slotA', false)).toBe(false)

    // 非法定义不会抛出未捕获拒绝，而是路由到 hooks.onError
    const root = makeSampleModel()
    await host.loadFromDefinition(root, { schemaVersion: 99 }, cfg)
    expect(host.currentPackage()).toBeNull()
    expect(errors.at(-1)).toContain('版本号')

    // 挂载合法 v2 组合包
    await host.loadFromDefinition(
      root,
      {
        schemaVersion: 2,
        name: 'in-place-host',
        variables: [{ key: 'speed', label: '风速', defaultValue: 10 }],
        plugins: [
          {
            key: 'slotA',
            label: '自定义槽位',
            pluginId: '0192f0aa-0000-7000-8000-000000000055',
            pluginSlug: 'custom.inplace',
            pluginVersion: '1.0.0',
            runtime: 'esm',
            entryFile: 'entry.mjs',
            source: 'uploaded',
            defaultEnabled: true,
            baseUrl: '/files/',
            config: { color: 'cyan' },
          },
        ],
      },
      cfg,
    )
    expect(errors.at(-1)).toBeNull()

    await vi.waitFor(() =>
      expect(host.currentDiagnostics()[0]?.status).toBe('active'),
    )
    const runtimeGroup = root.getObjectByName(
      'model-effect-runtime-in-place-host',
    )
    const slotGroup = runtimeGroup?.getObjectByName('effect-plugin-slotA')
    expect(slotGroup?.userData.mountCount).toBe(1)

    // 就地更新坐标容器
    host.setCoordTransform({
      position: [2, 3, 4],
      rotation: [0, 90, 0],
      scale: 1.5,
    })
    expect(runtimeGroup?.position.toArray()).toEqual([2, 3, 4])
    expect(runtimeGroup?.rotation.y).toBeCloseTo(Math.PI / 2)
    expect(runtimeGroup?.scale.x).toBe(1.5)

    // 就地热更新槽位配置，缺失槽位返回 false
    expect(host.applySlotConfig('missing', { color: 'blue' })).toBe(false)
    expect(host.applySlotConfig('slotA', { color: 'amber' })).toBe(true)
    await flushMicrotasks()
    expect(slotGroup?.userData.color).toBe('amber')
    expect(slotGroup?.userData.mountCount).toBe(1)

    // 就地切换显隐并在随后调变量滑块时保持该可见性
    expect(host.setSlotVisible('missing', false)).toBe(false)
    expect(host.setSlotVisible('slotA', false)).toBe(true)
    expect(slotGroup?.visible).toBe(false)
    expect(host.currentDiagnostics()[0]?.status).toBe('disabled')

    host.setValues({ speed: 35 })
    expect(slotGroup?.visible).toBe(false)

    expect(host.setSlotVisible('slotA', true)).toBe(true)
    expect(slotGroup?.visible).toBe(true)
    expect(host.currentDiagnostics()[0]?.status).toBe('active')

    host.dispose()
  })

  it('captureSnapshotDataUrl 支持 16:9 cover 裁剪、超体积降质/缩尺、PNG 回退及不可用兜底', () => {
    const createTestCore = (width: number, height: number) => {
      const container = document.createElement('div')
      const renderer = createHeadlessRenderer()
      renderer.domElement.width = width
      renderer.domElement.height = height
      return createSceneCore({ container, renderer })
    }

    // 1. 快照源宽高为 0 时直接返回 null
    const zeroCore = createTestCore(0, 0)
    expect(captureSnapshotDataUrl(zeroCore)).toBeNull()
    disposeScene(zeroCore)

    // 2. 宽图 (1600x600) -> 640x360 cover 居中裁剪水平两侧，零拉伸
    const wideCore = createTestCore(1600, 600)
    const drawCalls: unknown[][] = []
    const toDataUrlCalls: Array<{
      width: number
      height: number
      type: string
      quality: number | undefined
    }> = []
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          imageSmoothingEnabled: false,
          imageSmoothingQuality: 'low',
          drawImage: (...args: unknown[]) => {
            drawCalls.push(args)
          },
        }) as unknown as CanvasRenderingContext2D,
    )
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
      function (this: HTMLCanvasElement, type?: string, quality?: number) {
        toDataUrlCalls.push({
          width: this.width,
          height: this.height,
          type: type ?? 'image/png',
          quality,
        })
        return 'data:image/webp;base64,AAA='
      },
    )

    const wideUrl = captureSnapshotDataUrl(wideCore)
    expect(wideUrl).toBe('data:image/webp;base64,AAA=')
    // 1600x600 (8:3) 裁成 16:9 => sWidth = 600 * (16/9) = 1066.67, sx = (1600 - 1066.67) / 2 = 266.67
    expect(drawCalls[1]?.slice(1)).toEqual([
      expect.closeTo(266.67, 1),
      0,
      expect.closeTo(1066.67, 1),
      600,
      0,
      0,
      640,
      360,
    ])
    expect(toDataUrlCalls[0]).toEqual({
      width: 640,
      height: 360,
      type: 'image/webp',
      quality: 0.86,
    })
    disposeScene(wideCore)

    // 3. 竖图 (400x800) -> 居中裁剪垂直方向，且体积超 700 KiB 时先降 quality 再降分辨率
    drawCalls.length = 0
    toDataUrlCalls.length = 0
    const tallCore = createTestCore(400, 800)
    const oversized = `data:image/webp;base64,${'A'.repeat(700 * 1024)}`
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
      function (this: HTMLCanvasElement, type?: string, quality?: number) {
        toDataUrlCalls.push({
          width: this.width,
          height: this.height,
          type: type ?? 'image/png',
          quality,
        })
        if (this.width <= 480) return 'data:image/webp;base64,SMALL='
        return oversized
      },
    )
    const tallUrl = captureSnapshotDataUrl(tallCore)
    expect(tallUrl).toBe('data:image/webp;base64,SMALL=')
    // 400x800 裁成 16:9 => sHeight = 400 / (16/9) = 225, sy = (800 - 225) / 2 = 287.5
    expect(drawCalls[1]?.slice(1)).toEqual([0, 287.5, 400, 225, 0, 0, 640, 360])
    expect(toDataUrlCalls.map((c) => [c.width, c.quality])).toEqual([
      [640, 0.86],
      [640, 0.72],
      [640, 0.56],
      [640, 0.4],
      [480, 0.86],
    ])
    disposeScene(tallCore)

    // 4. WebP 抛错或返回 data:, 时回退 image/png；支持显式宽高/PNG/质量参数
    const pngCore = createTestCore(640, 360)
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
      function (this: HTMLCanvasElement, type?: string) {
        if (type === 'image/webp') throw new Error('webp unsupported')
        return 'data:image/png;base64,PNGDATA='
      },
    )
    expect(captureSnapshotDataUrl(pngCore)).toBe(
      'data:image/png;base64,PNGDATA=',
    )

    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
      function (this: HTMLCanvasElement, type?: string) {
        if (type === 'image/webp') return 'data:,'
        return 'data:image/png;base64,PNGFALLBACK='
      },
    )
    expect(captureSnapshotDataUrl(pngCore)).toBe(
      'data:image/png;base64,PNGFALLBACK=',
    )
    expect(
      captureSnapshotDataUrl(pngCore, {
        width: 320,
        height: 180,
        mimeType: 'image/png',
        quality: 0.7,
      }),
    ).toBe('data:image/png;base64,PNGFALLBACK=')

    // 5. 最小尺寸仍超 700 KiB、PNG 抛错或二次绘制异常时均返回 null
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      oversized,
    )
    expect(captureSnapshotDataUrl(pngCore)).toBeNull()

    const oversizedPng = `data:image/png;base64,${'P'.repeat(700 * 1024)}`
    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(
      oversizedPng,
    )
    expect(captureSnapshotDataUrl(pngCore)).toBeNull()

    vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(
      () => {
        throw new Error('toDataURL failed')
      },
    )
    expect(
      captureSnapshotDataUrl(pngCore, { mimeType: 'image/png' }),
    ).toBeNull()

    let drawCount = 0
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () =>
        ({
          drawImage: () => {
            drawCount += 1
            if (drawCount > 1) throw new Error('tainted')
          },
        }) as unknown as CanvasRenderingContext2D,
    )
    expect(captureSnapshotDataUrl(pngCore)).toBeNull()
    disposeScene(pngCore)
  })
})

describe('自动坐标拟合、试演舞台与 SinglePluginPreviewHost', () => {
  it('computeAutoCoordTransform 覆盖空模型、米级模型、厘米级大模型与极小模型', () => {
    expect(computeAutoCoordTransform(new THREE.Group())).toEqual({
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 1,
    })

    const meterRoot = new THREE.Group()
    const meterMesh = new THREE.Mesh(
      new THREE.BoxGeometry(2, 2, 2),
      new THREE.MeshBasicMaterial(),
    )
    meterMesh.position.set(1, 1, -0.5)
    meterRoot.add(meterMesh)
    expect(computeAutoCoordTransform(meterRoot)).toEqual({
      position: [1, 0, -0.5],
      rotation: [0, 0, 0],
      scale: 1,
    })

    const cmRoot = new THREE.Group()
    const cmMesh = new THREE.Mesh(
      new THREE.BoxGeometry(240, 240, 240),
      new THREE.MeshBasicMaterial(),
    )
    cmMesh.position.set(0, 120, 0)
    cmRoot.add(cmMesh)
    expect(computeAutoCoordTransform(cmRoot)).toEqual({
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 100,
    })

    const tinyRoot = new THREE.Group()
    tinyRoot.add(
      new THREE.Mesh(
        new THREE.BoxGeometry(0.01, 0.01, 0.01),
        new THREE.MeshBasicMaterial(),
      ),
    )
    expect(computeAutoCoordTransform(tinyRoot).scale).toBe(0.04)
  })

  it('buildPreviewStageModel 支持 grid、cylinder、sphere 与 box 四种舞台形态', () => {
    const grid = buildPreviewStageModel('grid')
    expect(grid.getObjectByName('PreviewStageShell')).toBeInstanceOf(THREE.Mesh)
    expect(grid.getObjectByName('PreviewStageCore')).toBeUndefined()

    const cylinder = buildPreviewStageModel('cylinder', [2, 2, 2])
    expect(cylinder.getObjectByName('PreviewStageShell')).toBeInstanceOf(
      THREE.Mesh,
    )
    expect(cylinder.getObjectByName('PreviewStageCore')).toBeUndefined()

    const sphere = buildPreviewStageModel('sphere', [2, 2, 2])
    expect(sphere.getObjectByName('PreviewStageShell')).toBeInstanceOf(
      THREE.Mesh,
    )
    expect(sphere.getObjectByName('PreviewStageCore')).toBeInstanceOf(
      THREE.Mesh,
    )

    const box = buildPreviewStageModel('box', [3, 2, 2])
    expect(box.getObjectByName('PreviewStageShell')).toBeInstanceOf(THREE.Mesh)
    expect(box.getObjectByName('PreviewStageCore')).toBeInstanceOf(THREE.Mesh)
  })

  it('SinglePluginPreviewHost 解析 shader、支持 coordTransform/fetchHeaders/诊断回调与变量平滑', async () => {
    const files: Record<string, string> = {
      'shader.json': JSON.stringify({
        geometry: { kind: 'cylinder', radius: '$config.radius', height: 2.0 },
        material: {
          vertexShader: 'shaders/v.glsl',
          fragmentShader: 'shaders/f.glsl',
          transparent: true,
        },
        uniforms: {
          uColor: { type: 'color', source: '$config.color' },
          uLevel: { type: 'float', source: '$var.levelVar' },
          uMissing: { type: 'float', source: '$var.absentVar' },
        },
      }),
      'shaders/v.glsl':
        'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
      'shaders/f.glsl':
        'uniform vec3 uColor;uniform float uLevel;void main(){gl_FragColor=vec4(uColor,uLevel);}',
    }

    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL) => {
        const url = String(input)
        const hit = Object.entries(files).find(([path]) => url.endsWith(path))
        if (hit === undefined) {
          return Promise.resolve(new Response('missing', { status: 404 }))
        }
        return Promise.resolve(
          new Response(hit[1], {
            status: 200,
            headers: { 'content-type': 'text/plain' },
          }),
        )
      }),
    )

    const stage = buildPreviewStageModel('cylinder', [2, 2, 2])
    stage.scale.setScalar(2)
    stage.updateMatrixWorld(true)

    const spec = makeSpec({
      key: 'preview',
      label: '液位',
      pluginSlug: 'custom.liquid',
      config: { radius: 0.8, color: '#00e5ff', levelVar: 'level' },
    })

    const statuses: string[] = []
    const host = new SinglePluginPreviewHost((d) => statuses.push(d.status))

    // 挂载前 update / updateConfig 安全空转
    host.update(0.05)
    await host.updateConfig({ radius: 1 })

    await host.mount(
      stage,
      spec,
      { level: 65, ignoredNaN: Number.NaN },
      { Authorization: 'Bearer preview' },
      { position: [1, 2, 3], rotation: [0, 90, 0], scale: 1.5 },
    )
    expect(statuses).toEqual(['loading', 'active'])

    const runnerGroup = stage.getObjectByName('effect-plugin-preview')
    expect(runnerGroup?.position.toArray()).toEqual([1, 2, 3])
    expect(runnerGroup?.scale.x).toBe(1.5)
    expect(runnerGroup?.rotation.y).toBeCloseTo(Math.PI / 2)

    // deltaS <= 0 跳过更新
    host.update(0)
    host.update(0.05)

    const mesh = stage.getObjectByName('shader-plugin-mesh-cylinder')
    expect(mesh).toBeInstanceOf(THREE.Mesh)
    if (
      mesh instanceof THREE.Mesh &&
      mesh.material instanceof THREE.ShaderMaterial
    ) {
      expect(mesh.material.uniforms.uLevel?.value).toBeCloseTo(65, 1)
    }

    await host.updateConfig({
      radius: 1.2,
      color: '#ff3355',
      levelVar: 'level',
    })
    host.setVariables({ level: 90, extra: 12, bad: Number.POSITIVE_INFINITY })
    host.update(1.0)
    const updatedMesh = stage.getObjectByName('shader-plugin-mesh-cylinder')
    expect(updatedMesh).toBeInstanceOf(THREE.Mesh)

    // 再测一次 builtin:mechanics 以走 getWorldScale 回调
    const builtinSpec: EffectPluginInstanceSpec = {
      key: 'mech-preview',
      label: '机械信标',
      pluginId: '0192f0aa-0000-7000-8000-000000000010',
      pluginSlug: 'builtin.mechanics',
      pluginVersion: '1.0.0',
      runtime: 'declarative',
      entryFile: 'builtin:mechanics',
      checksum: '',
      source: 'builtin',
      defaultEnabled: true,
      config: {},
      files: [],
    }
    await host.mount(stage, builtinSpec, { fanFrequency: 40 })
    host.update(0.05)
    host.dispose()
  })
})

describe('ESM 熔断器与资源追踪器基础契约', () => {
  it('连续 3 帧抛出异常后自动熔断并触发 dispose', () => {
    const disposed = vi.fn()
    const tripped = vi.fn()
    const wrapped = wrapWithCircuitBreaker(
      {
        mount: () => undefined,
        update: () => {
          throw new Error('shader boom')
        },
        dispose: disposed,
      },
      tripped,
    )
    const ctx = makeFakeContext(new THREE.Group())
    const frame = makeFrame()
    wrapped.update?.(ctx, frame)
    wrapped.update?.(ctx, frame)
    expect(tripped).not.toHaveBeenCalled()
    wrapped.update?.(ctx, frame)
    expect(tripped).toHaveBeenCalledWith('shader boom')
    expect(disposed).toHaveBeenCalledTimes(1)
  })

  it('ResourceTracker 释放已追踪资源并清空子图', () => {
    const tracker = new ResourceTracker()
    const disposeSpy = vi.fn()
    tracker.track({ dispose: disposeSpy })
    const group = new THREE.Group()
    group.add(
      new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial()),
    )
    tracker.dispose(group)
    expect(disposeSpy).toHaveBeenCalledTimes(1)
    expect(group.children).toHaveLength(0)
  })

  it('PluginInstanceRunner 在未知入口文件加载失败时落入 error 状态而非抛出', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('nope', { status: 404 }))),
    )
    const diagnostics: string[] = []
    const runner = new PluginInstanceRunner({
      spec: makeSpec({
        key: 'bad',
        label: 'bad',
        pluginId: '0192f0aa-0000-7000-8000-000000000099',
        pluginSlug: 'custom.missing',
        baseUrl: '/missing/',
      }),
      modelRoot: new THREE.Group(),
      readVar: () => 0,
      getWorldScale: () => 1,
      onStatusChange: (d) => diagnostics.push(d.status),
    })
    await runner.mount()
    expect(runner.diagnostic().status).toBe('error')
    expect(diagnostics).toEqual(['loading', 'error'])
    runner.dispose()
  })

  it('无 applyConfig 的 ESM 插件热改配置时自动重挂载并生效', async () => {
    const esmSource = `
      export default () => ({
        mount(ctx) {
          ctx.root.userData.mounts = (ctx.root.userData.mounts ?? 0) + 1;
          ctx.root.userData.lastColor = ctx.config.color;
        },
      });
    `
    stubEsmImportFromSource(esmSource)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(esmSource, { status: 200 }))),
    )
    const runner = new PluginInstanceRunner({
      spec: makeSpec({
        runtime: 'esm',
        entryFile: 'entry.mjs',
        config: { color: 'cyan' },
      }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    await runner.mount()
    expect(runner.group.userData).toMatchObject({
      mounts: 1,
      lastColor: 'cyan',
    })
    await runner.applyConfig({ color: 'red' })
    expect(runner.group.userData).toMatchObject({ mounts: 2, lastColor: 'red' })
    expect(runner.diagnostic().status).toBe('active')
    runner.dispose()
  })

  it('ESM 插件 applyConfig 抛错时保持 error 状态并回收追踪资源', async () => {
    const failApplySrc = `
      export default () => ({
        mount(ctx) {
          const mesh = new ctx.THREE.Mesh(
            new ctx.THREE.BoxGeometry(1, 1, 1),
            new ctx.THREE.MeshBasicMaterial(),
          );
          ctx.root.add(mesh);
          ctx.track({ dispose() { ctx.root.userData.gpuDisposed = (ctx.root.userData.gpuDisposed ?? 0) + 1; } });
        },
        applyConfig() {
          throw new Error('boom-in-applyConfig');
        },
      });
    `
    stubEsmImportFromSource(failApplySrc)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(failApplySrc, { status: 200 }))),
    )
    const history: EffectPluginDiagnostic[] = []
    const runner = new PluginInstanceRunner({
      spec: makeSpec({ runtime: 'esm', entryFile: 'entry.mjs' }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
      onStatusChange: (d) => history.push(d),
    })
    await runner.mount()
    expect(runner.group.children).toHaveLength(1)
    await runner.applyConfig({ next: 1 })
    expect(runner.diagnostic()).toMatchObject({
      status: 'error',
      error: 'boom-in-applyConfig',
    })
    expect(runner.group.children).toHaveLength(0)
    expect(runner.group.userData.gpuDisposed).toBe(1)
    await runner.applyConfig({ next: 2 })
    expect(runner.diagnostic()).toMatchObject({
      status: 'error',
      error: 'boom-in-applyConfig',
    })
    expect(history.at(-1)?.status).toBe('error')
    runner.dispose()
  })

  it('ESM 插件 mount 中途抛错与异步 mount 期间被销毁时均回收追踪资源', async () => {
    const midThrowSrc = `
      export default () => ({
        mount(ctx) {
          ctx.root.add(new ctx.THREE.Mesh(new ctx.THREE.BoxGeometry(), new ctx.THREE.MeshBasicMaterial()));
          ctx.track({ dispose() { ctx.root.userData.midDisposed = (ctx.root.userData.midDisposed ?? 0) + 1; } });
          throw new Error('mid-mount-boom');
        },
      });
    `
    stubEsmImportFromSource(midThrowSrc)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(midThrowSrc, { status: 200 }))),
    )
    const runner2 = new PluginInstanceRunner({
      spec: makeSpec({ runtime: 'esm', entryFile: 'entry.mjs' }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    await runner2.mount()
    expect(runner2.diagnostic()).toMatchObject({
      status: 'error',
      error: 'mid-mount-boom',
    })
    expect(runner2.group.children).toHaveLength(0)
    expect(runner2.group.userData.midDisposed).toBe(1)
    runner2.dispose()

    const lateAllocSrc = `
      export default () => ({
        async mount(ctx) {
          await new Promise((resolve) => { ctx.root.userData.resume = resolve; });
          ctx.root.add(new ctx.THREE.Mesh(new ctx.THREE.BoxGeometry(), new ctx.THREE.MeshBasicMaterial()));
          ctx.track({ dispose() { ctx.root.userData.lateDisposed = (ctx.root.userData.lateDisposed ?? 0) + 1; } });
        },
      });
    `
    stubEsmImportFromSource(lateAllocSrc)
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response(lateAllocSrc, { status: 200 }))),
    )
    const runner3 = new PluginInstanceRunner({
      spec: makeSpec({ runtime: 'esm', entryFile: 'entry.mjs' }),
      modelRoot: makeSampleModel(),
      readVar: () => 0,
      getWorldScale: () => 1,
    })
    const mount3 = runner3.mount()
    await vi.waitFor(() =>
      expect(typeof runner3.group.userData.resume).toBe('function'),
    )
    runner3.dispose()
    const resume = runner3.group.userData.resume as () => void
    resume()
    await mount3
    expect(runner3.group.children).toHaveLength(0)
    expect(runner3.group.userData.lateDisposed).toBe(1)
  })

  it('v2 内置插件共享运行时主题控制器，热改 holoFloor 配置不会破坏当前主题与 X-Ray 状态', async () => {
    const model = makeSampleModel()
    const shell = model.getObjectByName('TankShell') as THREE.Mesh
    const stdMat = (
      shell.material as THREE.Material[]
    )[0] as THREE.MeshStandardMaterial
    stdMat.color.set('#ffffff')

    const pkg = parseModelEffectPackage({
      schemaVersion: 2,
      name: 'v2-shared-theme',
      themes: [
        {
          key: 'blue',
          label: '蓝',
          swatch: '#0055ff',
          materialOverrides: { TankMetal: { color: '#0055ff' } },
        },
        {
          key: 'red',
          label: '红',
          swatch: '#ff2222',
          materialOverrides: { TankMetal: { color: '#ff2222' } },
        },
      ],
      xray: { shellNodeNames: ['TankShell'], shellOpacity: 0.2 },
      plugins: [
        {
          key: 'floor',
          label: '底座',
          pluginSlug: 'builtin.holo-floor',
          entryFile: 'builtin:holoFloor',
          defaultEnabled: true,
          config: { width: 6, depth: 4 },
        },
      ],
    })

    // Case A: 先套 blue + xray=true 再等插件挂载，随后切 red + xray=false 再改 holoFloor 配置
    const runtimeA = new ModelEffectRuntime(pkg, model)
    runtimeA.applyState(
      normalizeModelEffect({
        enabled: true,
        effectId: 'e-a',
        theme: 'blue',
        xray: true,
      }),
      undefined,
    )
    await vi.waitFor(() =>
      expect(runtimeA.pluginDiagnostics()[0]?.status).toBe('active'),
    )
    runtimeA.applyState(
      normalizeModelEffect({
        enabled: true,
        effectId: 'e-a',
        theme: 'red',
        xray: false,
      }),
      undefined,
    )
    runtimeA.applyPluginConfig('floor', { width: 10, depth: 5 })
    await flushMicrotasks()
    expect(stdMat.color.getHexString()).toBe('ff2222')
    expect(stdMat.transparent).toBe(false)
    expect(stdMat.opacity).toBe(1)
    runtimeA.dispose()

    // Case B: 插件先挂载再套 red + xray=true，改 holoFloor 配置后仍保持 red + xray=true
    const runtimeB = new ModelEffectRuntime(pkg, model)
    await vi.waitFor(() =>
      expect(runtimeB.pluginDiagnostics()[0]?.status).toBe('active'),
    )
    runtimeB.applyState(
      normalizeModelEffect({
        enabled: true,
        effectId: 'e-b',
        theme: 'red',
        xray: true,
      }),
      undefined,
    )
    runtimeB.applyPluginConfig('floor', { width: 12, depth: 6 })
    await flushMicrotasks()
    expect(stdMat.color.getHexString()).toBe('ff2222')
    expect(stdMat.transparent).toBe(true)
    expect(stdMat.opacity).toBeCloseTo(0.2)
    runtimeB.dispose()
  })
})
