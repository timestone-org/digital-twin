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
  PluginInstanceRunner,
  SinglePluginPreviewHost,
  buildPreviewStageModel,
  computeAutoCoordTransform,
} from '../src/modelEffects/pluginRunner'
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
    expect(ctl.dock.layers.value[0]).toEqual({
      key: 'floor',
      label: '全息底座',
      enabled: true,
    })
    ctl.dock.toggleLayer('floor')
    expect(ctl.dock.layers.value[0]?.enabled).toBe(false)
    ctl.dispose()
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
})
