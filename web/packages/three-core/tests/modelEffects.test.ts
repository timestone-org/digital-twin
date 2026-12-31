/**
 * @fileoverview 验证模型特效声明式解析、四类图层运行、主题与透视还原及宿主生命周期契约。
 */
import { normalizeModelEffect, normalizeTwinConfig } from '@dt/twin-config'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import { ModelThemeController } from '../src/modelEffects/themeController'
import { buildNodeIndex } from '../src/nodeIndex'
import { PartsLayer } from '../src/partsLayer'
import { ModelEffectHost } from '../src/modelEffects/effectHost'
import {
  ModelEffectRuntime,
  evaluateEffectScenario,
} from '../src/modelEffects/runtime'
import { parseModelEffectPackage } from '../src/modelEffects/schema'

/** 构造包含四类图层与完整配置的测试用模型特效原始包。 */
function sampleRawPackage(): Record<string, unknown> {
  return {
    schemaVersion: 1,
    name: 'AHU-01 全息特效',
    description: '测试用完整四图层声明包',
    coordTransform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
    variables: [
      {
        key: 'fanFrequency',
        label: '送风机频率',
        unit: 'Hz',
        defaultValue: 45,
        min: 0,
        max: 60,
      },
      {
        key: 'coolingValve',
        label: '表冷阀',
        unit: '%',
        defaultValue: 60,
        min: 0,
        max: 100,
      },
      {
        key: 'heatingValve',
        label: '加热阀',
        unit: '%',
        defaultValue: 0,
        min: 0,
        max: 100,
      },
      {
        key: 'humidifierValve',
        label: '加湿阀',
        unit: '%',
        defaultValue: 30,
        min: 0,
        max: 100,
      },
      {
        key: 'faultState',
        label: '故障',
        kind: 'boolean',
        defaultValue: false,
      },
    ],
    themes: [
      {
        key: 'cyber',
        label: '赛博蓝',
        swatch: '#00d2ff',
        brushedMetalMaterials: ['Cabinet_Outer_Titanium'],
        materialOverrides: {
          Cabinet_Outer_Titanium: {
            color: '#1b3554',
            metalness: 0.88,
            roughness: 0.25,
          },
        },
        floorPalette: {
          gridPrimary: '#00d2ff',
          gridSecondary: '#0c233a',
          ringColor: '#00f5ff',
          frameColor: '#00c8ff',
        },
      },
      {
        key: 'obsidian',
        label: '黑曜金',
        swatch: '#f5b942',
        materialOverrides: {
          Cabinet_Outer_Titanium: {
            color: '#14171f',
            metalness: 0.9,
            roughness: 0.22,
          },
        },
      },
    ],
    xray: {
      shellNodeNames: ['Cabinet_Housing'],
      shellOpacity: 0.16,
      wireframeColor: '#00f0ff',
      wireframeOpacity: 0.4,
    },
    layers: [
      {
        key: 'airflow',
        label: '流体风道',
        kind: 'airflow',
        defaultEnabled: true,
        streamlines: [
          {
            points: [
              [-6, 1.5, 0],
              [-1.5, 1.5, 0],
              [5.5, 1.5, 0],
            ],
            radius: 0.03,
            phase: 0,
          },
        ],
        particleCount: 40,
        particleSize: 0.2,
        swirlZone: {
          xMin: 4.5,
          xMax: 6.2,
          center: [5.5, 1.5, 0],
          radius: 0.6,
          strength: 1,
        },
        chevrons: [
          {
            points: [
              [-5, 1.5, 0],
              [4, 1.5, 0],
            ],
            count: 2,
            size: 0.4,
            colorMode: 'intake',
          },
        ],
      },
      {
        key: 'thermal',
        label: '热力学',
        kind: 'thermal',
        defaultEnabled: true,
        chambers: [
          {
            key: 'cooling',
            intensityVar: 'coolingValve',
            maxValue: 100,
            minThreshold: 1,
            color: '#00d8ff',
            secondaryColor: '#0077cc',
            flowDir: -1,
            lightPos: [-1.5, 1.5, 0],
            lightDistance: 5,
            lightIntensity: 4,
            curtains: [
              { position: [-1.5, 1.5, 0], size: [1.2, 2.0], rotationY: 90 },
            ],
            particles: {
              count: 24,
              boundsMin: [-2, 0.2, -0.5],
              boundsMax: [-1, 2.4, 0.5],
              size: 0.14,
              speed: 0.6,
            },
            emissiveMaterials: [
              {
                materialName: 'Coil_Cooling_Cryo',
                baseColor: '#00aaff',
                baseIntensity: 1.5,
                pulseAmp: 0.3,
                pulseFreq: 3,
              },
            ],
          },
        ],
        pipes: [
          {
            key: 'coolPipe',
            intensityVar: 'coolingValve',
            color: '#00e5ff',
            radius: 0.03,
            speed: 1.2,
            paths: [
              [
                [-1.5, 0.5, 0.9],
                [-1.5, 2.8, 0.9],
              ],
            ],
          },
        ],
        mist: {
          intensityVar: 'humidifierValve',
          color: '#7cf7e4',
          nozzleX: 2.2,
          yMin: 0.5,
          yMax: 2.0,
          zMin: -0.4,
          zMax: 0.4,
          rows: 2,
          cols: 2,
          coneHeight: 1.0,
          coneRadius: 0.2,
          dropletCount: 24,
          dropletBoundsMin: [2.0, 0.3, -0.5],
          dropletBoundsMax: [3.4, 2.2, 0.5],
          dropletSize: 0.2,
        },
      },
      {
        key: 'mechanics',
        label: '风机机械与信标',
        kind: 'mechanics',
        defaultEnabled: true,
        rotors: [
          {
            nodeName: 'Pulley_Fan_Large',
            axis: 'z',
            speedVar: 'fanFrequency',
            speedMax: 50,
            rpmAtMax: 120,
            direction: -1,
          },
        ],
        vibrators: [
          {
            nodeName: 'Fan_Motor_Base',
            speedVar: 'fanFrequency',
            speedMax: 50,
            amplitude: 0.005,
          },
        ],
        impellers: [
          {
            center: [5.5, 1.3, 0],
            radius: 0.5,
            bladeCount: 6,
            speedVar: 'fanFrequency',
            speedMax: 50,
            color: '#00e5ff',
            hubColor: '#1e3a5f',
          },
        ],
        belts: [
          {
            paths: [
              [
                [5.0, 0.8, 0.6],
                [6.0, 1.2, 0.6],
              ],
            ],
            speedVar: 'fanFrequency',
            speedMax: 50,
            color: '#00ffaa',
            radius: 0.02,
          },
        ],
        radarCollars: [
          {
            center: [5.5, 0.8, 0.6],
            radius: 0.3,
            speedVar: 'fanFrequency',
            faultVar: 'faultState',
            normalColor: '#00ffaa',
            standbyColor: '#f59e0b',
            faultColor: '#ff3b4e',
          },
        ],
        beaconTower: {
          position: [5.5, 3.2, 0],
          height: 0.6,
          radius: 0.1,
          speedVar: 'fanFrequency',
          faultVar: 'faultState',
          runColor: '#00ff9d',
          standbyColor: '#fbbf24',
          faultColor: '#ff3352',
        },
        edgeLeds: {
          paths: [
            [
              [-7, 0.1, 0.9],
              [7, 0.1, 0.9],
            ],
          ],
          speedVar: 'fanFrequency',
          coolVar: 'coolingValve',
          heatVar: 'heatingValve',
          faultVar: 'faultState',
          radius: 0.02,
        },
        indicatorHalos: [
          {
            position: [-1.5, 2.9, 0.9],
            materialName: 'Coil_Cooling_Cryo',
            activeVar: 'coolingValve',
            minThreshold: 1,
            color: '#00e5ff',
            size: 0.3,
          },
        ],
      },
      {
        key: 'holoFloor',
        label: '全息底座',
        kind: 'holoFloor',
        defaultEnabled: true,
        y: -0.02,
        width: 16,
        depth: 4,
        gridSize: 24,
        coolVar: 'coolingValve',
        heatVar: 'heatingValve',
        speedVar: 'fanFrequency',
      },
    ],
    cameraPresets: [
      {
        key: 'hero',
        label: '全景',
        position: [0, 4.5, 12],
        target: [0, 2, 0],
        fov: 42,
      },
    ],
  }
}

/** 构建包含外壳、盘管、皮带轮与电机底座的测试模型。 */
function makeFakeModel(): {
  root: THREE.Group
  shellMat: THREE.MeshStandardMaterial
  coilMat: THREE.MeshStandardMaterial
  pulley: THREE.Group
} {
  const root = new THREE.Group()
  const shellMat = new THREE.MeshStandardMaterial({
    name: 'Cabinet_Outer_Titanium',
    color: '#223344',
    metalness: 0.5,
    roughness: 0.5,
  })
  const cabinet = new THREE.Group()
  cabinet.name = 'Cabinet_Housing'
  cabinet.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), shellMat))
  const coilMat = new THREE.MeshStandardMaterial({
    name: 'Coil_Cooling_Cryo',
    color: '#1166aa',
  })
  const coil = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), coilMat)
  coil.name = 'Cooling_Coil'
  const pulley = new THREE.Group()
  pulley.name = 'Pulley_Fan_Large'
  const motor = new THREE.Group()
  motor.name = 'Fan_Motor_Base'
  root.add(cabinet, coil, pulley, motor)
  return { root, shellMat, coilMat, pulley }
}

afterEach(() => {
  resetTwinModelHost()
  vi.restoreAllMocks()
})

/** 验证模型特效声明包解析与版本校验契约。 */
describe('parseModelEffectPackage', () => {
  /** 验证解析完整四图层特效包并拒绝非法版本号。 */
  it('解析完整的四图层特效包并拒绝非法版本号', () => {
    const pkg = parseModelEffectPackage(sampleRawPackage())
    expect(pkg.layers.map((l) => l.kind)).toEqual([
      'airflow',
      'thermal',
      'mechanics',
      'holoFloor',
    ])
    expect(pkg.themes).toHaveLength(2)
    expect(pkg.cameraPresets).toHaveLength(1)
    expect(() => parseModelEffectPackage({ schemaVersion: 99 })).toThrow(
      /版本号/,
    )
  })
})

/** 验证模型特效运行时的主题、透视、动画推进与复原行为。 */
describe('ModelEffectRuntime', () => {
  /** 验证应用主题与透视并推进动画后，销毁时完整还原原始材质与节点姿态。 */
  it('应用主题/X-Ray、推进变量与旋转，并在 dispose 时完整复原原始材质与节点', () => {
    const { root, shellMat, pulley } = makeFakeModel()
    const origHex = shellMat.color.getHexString()
    const pkg = parseModelEffectPackage(sampleRawPackage())
    const runtime = new ModelEffectRuntime(pkg, root)

    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      theme: 'cyber',
      xray: true,
      variables: [
        {
          key: 'fanFrequency',
          mode: 'point',
          scale: 1,
          offset: 0,
          fallback: 0,
        },
      ],
    })
    runtime.applyState(cfg, { fanFrequency: 50 })
    expect(shellMat.transparent).toBe(true)
    expect(shellMat.opacity).toBeCloseTo(0.16)
    expect(shellMat.color.getHexString()).toBe('1b3554')

    root.scale.setScalar(100)
    root.updateMatrixWorld(true)
    runtime.update(0.05)
    expect(pulley.rotation.z).not.toBe(0)

    runtime.applyState(
      cfg,
      { fanFrequency: 50 },
      { theme: 'obsidian', xray: false, varOverrides: { faultState: 1 } },
    )
    expect(shellMat.transparent).toBe(false)
    expect(shellMat.color.getHexString()).toBe('14171f')
    runtime.update(0.05)

    runtime.dispose()
    expect(shellMat.color.getHexString()).toBe(origHex)
    expect(pulley.rotation.z).toBe(0)
  })
})

/** 验证模型特效宿主的远程加载、工况切换与卸载清理行为。 */
describe('ModelEffectHost', () => {
  /** 验证按注入地址拉取挂载特效并在销毁时清空当前状态。 */
  it('按注入 URL 拉取并挂载特效，禁用或卸载时清空', async () => {
    const { root } = makeFakeModel()
    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveModelEffectUrl: (_ref, id) => `/oss/models/a/effects/${id}.json`,
    })
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(sampleRawPackage()),
    })
    vi.stubGlobal('fetch', fetchMock)

    const loaded: unknown[] = []
    const host = new ModelEffectHost((pkg) => loaded.push(pkg))
    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
    })
    host.sync(root, 'asset:0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f', cfg, {})
    await vi.waitFor(() => expect(host.currentPackage()).not.toBeNull())
    expect(fetchMock).toHaveBeenCalledTimes(1)
    host.update(0.03)
    host.dispose()
    expect(host.currentPackage()).toBeNull()
    expect(loaded.at(-1)).toBeNull()
  })

  /** 验证根据工况条件自动切换当前场景并触发宿主回调。 */
  it('按场景条件自动切换 activeScenario 并通知宿主回调', async () => {
    const { root } = makeFakeModel()
    configureTwinModelHost({
      resolveModelUrl: () => '',
      resolveModelEffectUrl: (_ref, id) => `/oss/models/a/effects/${id}.json`,
    })
    const raw = sampleRawPackage()
    raw.scenarios = [
      {
        key: 'standby',
        label: '停机待机',
        color: '#94a3b8',
        description: '风机停止',
        all: [{ var: 'fanFrequency', op: 'lte', value: 0.5 }],
        layerOverrides: { airflow: false, thermal: false },
      },
      {
        key: 'cooling',
        label: '表冷制冷',
        color: '#00d8ff',
        all: [
          { var: 'fanFrequency', op: 'gt', value: 1 },
          { var: 'coolingValve', op: 'gte', value: 10 },
        ],
        layerOverrides: { airflow: true, thermal: true },
      },
      {
        key: 'vent',
        label: '纯通风',
        color: '#10b981',
        layerOverrides: { thermal: false },
      },
    ]
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(raw) }),
    )

    const events: Array<string | null> = []
    const host = new ModelEffectHost(undefined, (sc) => {
      events.push(sc?.key ?? null)
    })
    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      variables: [
        {
          key: 'fanFrequency',
          mode: 'point',
          scale: 1,
          offset: 0,
          fallback: 0,
        },
        {
          key: 'coolingValve',
          mode: 'point',
          scale: 1,
          offset: 0,
          fallback: 0,
        },
      ],
    })

    host.sync(root, 'asset:0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f', cfg, {
      fanFrequency: 0,
      coolingValve: 0,
    })
    await vi.waitFor(() => expect(host.currentScenario()?.key).toBe('standby'))
    host.setValues({ fanFrequency: 40, coolingValve: 65 })
    expect(host.currentScenario()?.key).toBe('cooling')
    host.setValues({ fanFrequency: 40, coolingValve: 0 })
    expect(host.currentScenario()?.key).toBe('vent')
    expect(events).toEqual([null, 'standby', 'cooling', 'vent'])
    host.dispose()
    expect(host.currentScenario()).toBeNull()
  })
})

/** 验证自动工况匹配优先级、扩展特效能力与材质协同所有权。 */
describe('自动工况匹配与扩展三机特效能力', () => {
  /** 验证按条件优先级与兜底场景匹配当前工况。 */
  it('evaluateEffectScenario 按优先级求值 all/any 条件与兜底场景', () => {
    const pkg = parseModelEffectPackage({
      ...sampleRawPackage(),
      scenarios: [
        {
          key: 'standby',
          label: '停机',
          color: '#94a3b8',
          all: [{ var: 'fanFrequency', op: 'lte', value: 0.5 }],
        },
        {
          key: 'combo',
          label: '复合',
          color: '#a855f7',
          all: [{ var: 'heatingValve', op: 'gt', value: 2 }],
          any: [
            { var: 'coolingValve', op: 'gt', value: 2 },
            { var: 'coolingBypass', op: 'gt', value: 2 },
          ],
        },
        { key: 'vent', label: '纯通风', color: '#10b981' },
      ],
    })
    /**
     * 基于测试变量表构造变量读取函数。
     * @param vals 变量键值映射
     */
    const readFrom = (vals: Record<string, number>) => (k: string) =>
      vals[k] ?? 0
    expect(
      evaluateEffectScenario(
        pkg.scenarios,
        readFrom({ fanFrequency: 0, heatingValve: 20, coolingValve: 30 }),
      )?.key,
    ).toBe('standby')
    expect(
      evaluateEffectScenario(
        pkg.scenarios,
        readFrom({ fanFrequency: 35, heatingValve: 10, coolingBypass: 15 }),
      )?.key,
    ).toBe('combo')
    expect(
      evaluateEffectScenario(pkg.scenarios, readFrom({ fanFrequency: 35 }))
        ?.key,
    ).toBe('vent')
  })

  /** 验证模拟预设或禁用自动匹配的场景不会抢占运行态工况。 */
  it('仅含 presetValues 或标记 autoMatch=false 的模拟预设不会在运行态无条件抢占工况', () => {
    const pkg = parseModelEffectPackage({
      ...sampleRawPackage(),
      scenarios: [
        {
          key: 'sim_only',
          label: '模拟预设 1',
          color: '#00e5ff',
          presetValues: { fanFrequency: 45 },
        },
        {
          key: 'sim_empty',
          label: '空模拟预设',
          color: '#00e5ff',
          autoMatch: false,
          presetValues: {},
        },
        {
          key: 'fault',
          label: '故障告警',
          color: '#ef4444',
          all: [{ var: 'fanFrequency', op: 'gt', value: 60 }],
        },
      ],
    })
    /**
     * 基于测试变量表构造变量读取函数。
     * @param vals 变量键值映射
     */
    const readFrom = (vals: Record<string, number>) => (k: string) =>
      vals[k] ?? 0
    expect(
      evaluateEffectScenario(pkg.scenarios, readFrom({ fanFrequency: 0 })),
    ).toBeNull()
    expect(
      evaluateEffectScenario(pkg.scenarios, readFrom({ fanFrequency: 65 }))
        ?.key,
    ).toBe('fault')
  })

  /** 验证图层显隐覆写遵守用户大于配置大于场景的优先级。 */
  it('应用场景图层覆盖并遵守 用户覆写 > 配置覆写 > 场景覆写 优先级', () => {
    const { root } = makeFakeModel()
    const base = sampleRawPackage()
    base.scenarios = [
      {
        key: 'standby',
        label: '停机待机',
        color: '#94a3b8',
        all: [{ var: 'fanFrequency', op: 'lte', value: 0.5 }],
        layerOverrides: { airflow: false, thermal: false },
      },
    ]
    const pkg = parseModelEffectPackage(base)
    const runtime = new ModelEffectRuntime(pkg, root)
    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      variables: [
        {
          key: 'fanFrequency',
          mode: 'point',
          scale: 1,
          offset: 0,
          fallback: 0,
        },
      ],
    })
    runtime.applyState(cfg, { fanFrequency: 0 })
    expect(runtime.activeScenario()?.key).toBe('standby')
    expect(runtime.group.getObjectByName('effect-layer-airflow')?.visible).toBe(
      false,
    )
    runtime.applyState(
      cfg,
      { fanFrequency: 0 },
      { layerOverrides: { airflow: true } },
    )
    expect(runtime.group.getObjectByName('effect-layer-airflow')?.visible).toBe(
      true,
    )
    runtime.dispose()
  })

  /** 验证多分支风道遮罩、双风机、热力学漂移与坐标缩放振动效果。 */
  it('支持多分支风道阀门遮罩、双风机、热力学漂移与 coordScale 振动缩放', () => {
    const { root } = makeFakeModel()
    const motor = root.getObjectByName('Fan_Motor_Base')
    const base = sampleRawPackage()
    base.coordTransform = {
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      scale: 100,
    }
    base.variables = [
      ...(base.variables as unknown[]),
      { key: 'returnFrequency', label: '回风机', defaultValue: 30 },
      { key: 'freshDamper', label: '新风阀', defaultValue: 0 },
      { key: 'coolingBypass', label: '二次表冷', defaultValue: 40 },
    ]
    const pkg = parseModelEffectPackage({
      ...base,
      layers: [
        {
          key: 'airflow',
          label: '多分支风道',
          kind: 'airflow',
          defaultEnabled: true,
          speedVar: 'fanFrequency',
          returnSpeedVar: 'returnFrequency',
          coolVar: 'coolingValve',
          coolSecondaryVar: 'coolingBypass',
          freshDamperVar: 'freshDamper',
          streamlines: [
            {
              points: [
                [-4, 1, 0],
                [0, 1, 0],
                [4, 1, 0],
              ],
              branch: 'fresh',
              radius: 0.03,
            },
          ],
          particleCount: 16,
          particleSize: 0.2,
          swirlZones: [
            {
              xMin: -5,
              xMax: -3,
              center: [-4, 1, 0],
              radius: 0.5,
              strength: 1,
            },
          ],
        },
        {
          key: 'thermal',
          label: '扩展热力',
          kind: 'thermal',
          defaultEnabled: true,
          chambers: [
            {
              key: 'steamCool',
              intensityVar: 'coolingValve',
              secondaryIntensityVar: 'coolingBypass',
              color: '#00d8ff',
              particles: {
                count: 10,
                boundsMin: [-1, 0.5, -0.5],
                boundsMax: [1, 2, 0.5],
                size: 0.2,
                speed: 0.5,
                driftX: 0.4,
              },
            },
          ],
        },
        {
          key: 'mechanics',
          label: '机械',
          kind: 'mechanics',
          defaultEnabled: true,
          vibrators: [
            {
              nodeName: 'Fan_Motor_Base',
              speedVar: 'fanFrequency',
              speedMax: 50,
              amplitude: 0.004,
            },
          ],
        },
        {
          key: 'holoFloor',
          label: '底座',
          kind: 'holoFloor',
          defaultEnabled: true,
          center: [1, -0.5],
          coolVar: 'coolingValve',
          coolSecondaryVar: 'coolingBypass',
          steamVar: 'humidifierValve',
          speedVar: 'fanFrequency',
          secondarySpeedVar: 'returnFrequency',
        },
      ],
    })
    const runtime = new ModelEffectRuntime(pkg, root)
    runtime.applyState(
      normalizeModelEffect({
        enabled: true,
        effectId: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      }),
      {
        fanFrequency: 50,
        coolingValve: 0,
        coolingBypass: 60,
        freshDamper: 0,
      },
    )
    runtime.update(0.05)
    expect(Math.abs(motor?.position.y ?? 0)).toBeGreaterThan(0.05)
    expect(Math.abs(motor?.position.y ?? 0)).toBeLessThanOrEqual(0.4)
    expect(Math.abs(motor?.position.x ?? 0)).toBeLessThanOrEqual(0.4)
    const airflowLayer = runtime.group.getObjectByName('effect-layer-airflow')
    const pointsObj = airflowLayer?.children.find(
      (c): c is THREE.Points => c instanceof THREE.Points,
    )
    const posAttr = pointsObj?.geometry.getAttribute('position')
    expect(posAttr?.getY(0)).toBeLessThan(-1000)
    runtime.dispose()
  })

  /** 验证多分支箭头、喷雾、边灯渐变、地光全工况、降速偏好及异常边界。 */
  it('覆盖多分支箭头、加湿喷雾、边灯渐变、地光全工况、降速偏好与主题边界', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    )
    const { root } = makeFakeModel()
    root.traverse((obj) => {
      if (
        obj instanceof THREE.Mesh &&
        obj.material instanceof THREE.MeshStandardMaterial
      ) {
        obj.material.name =
          obj.name === 'Cooling_Coil'
            ? 'Fan_Blades_Highlight'
            : obj.material.name
      }
    })
    const pkg = parseModelEffectPackage({
      ...sampleRawPackage(),
      themes: [
        {
          key: 'emissive',
          label: '自发光',
          swatch: '#ffffff',
          materialOverrides: {
            Cabinet_Outer_Titanium: {
              emissive: '#002244',
              emissiveIntensity: 0.4,
            },
          },
        },
      ],
      layers: [
        {
          key: 'airflow',
          label: '风道',
          kind: 'airflow',
          defaultEnabled: true,
          returnSpeedVar: 'fanFrequency',
          chevrons: [
            {
              points: [
                [-2, 1, 0],
                [2, 1, 0],
              ],
              branch: 'fresh',
              count: 1,
            },
            {
              points: [
                [-2, 1, 0],
                [2, 1, 0],
              ],
              branch: 'exhaust',
              count: 1,
            },
            {
              points: [
                [0, 1, -2],
                [0, 1, 2],
              ],
              branch: 'return',
              count: 1,
            },
          ],
        },
        {
          key: 'thermal',
          label: '喷雾',
          kind: 'thermal',
          defaultEnabled: true,
          mist: {
            intensityVar: 'humidifierValve',
            color: '#7cf7e4',
            nozzleX: 2,
            yMin: 0.5,
            yMax: 1.5,
            zMin: -0.4,
            zMax: 0.4,
            rows: 1,
            cols: 1,
            coneHeight: 0.8,
            coneRadius: 0.2,
            dropletCount: 16,
            dropletBoundsMin: [2, 0.5, -0.4],
            dropletBoundsMax: [2.2, 1.5, 0.4],
            dropletSize: 0.2,
          },
        },
        {
          key: 'mechanics',
          label: '机械与边灯',
          kind: 'mechanics',
          defaultEnabled: true,
          bladeMaterialName: 'Fan_Blades_Highlight',
          secondarySpeedVar: 'coolingValve',
          edgeLeds: {
            paths: [
              [
                [-2, 0, 0],
                [2, 0, 0],
              ],
            ],
            speedVar: 'fanFrequency',
            secondarySpeedVar: 'coolingValve',
            coolVar: 'coolingValve',
            heatVar: 'heatingValve',
            steamVar: 'humidifierValve',
            faultVar: 'faultState',
          },
        },
        {
          key: 'holoFloor',
          label: '地盘',
          kind: 'holoFloor',
          defaultEnabled: true,
          coolVar: 'coolingValve',
          heatVar: 'heatingValve',
          steamVar: 'humidifierValve',
          mistVar: 'humidifierValve',
          speedVar: 'fanFrequency',
        },
        { key: 'unknownKind', label: '忽略未知类型', kind: 'unknown' },
      ],
    })
    const runtime = new ModelEffectRuntime(pkg, root)
    expect(
      runtime.group.getObjectByName('effect-layer-unknownKind'),
    ).toBeUndefined()
    runtime.update(0)

    const cfg = normalizeModelEffect({
      enabled: true,
      effectId: 'e1',
      theme: 'missing-theme',
      xray: true,
    })
    runtime.applyState(cfg, {
      fanFrequency: 0,
      coolingValve: 0,
      heatingValve: 0,
      humidifierValve: 0,
    })
    for (let i = 0; i < 6; i++) runtime.update(0.1)
    runtime.applyState(cfg, {
      fanFrequency: 40,
      coolingValve: 20,
      heatingValve: 80,
      humidifierValve: 0,
    })
    for (let i = 0; i < 6; i++) runtime.update(0.1)
    runtime.applyState(
      { ...cfg, xray: false },
      {
        fanFrequency: 40,
        coolingValve: 0,
        heatingValve: 0,
        humidifierValve: 90,
      },
    )
    for (let i = 0; i < 12; i++) runtime.update(0.1)
    runtime.applyState(cfg, {
      fanFrequency: 40,
      coolingValve: 0,
      heatingValve: 0,
      humidifierValve: 0,
    })
    runtime.update(0.05)

    runtime.dispose()
    expect(() => parseModelEffectPackage('not-object')).toThrow()
    expect(() => parseModelEffectPackage({ schemaVersion: 99 })).toThrow()
  })

  /** 验证部件层重建与主题控制器的材质协同所有权及销毁还原契约。 */
  it('PartsLayer 重建与 ModelThemeController 协同所有权：主题/X-Ray 跟随新克隆材质，释放后不残留已销毁 bumpMap 或透视不透明度', () => {
    const root = new THREE.Group()
    const origMat = new THREE.MeshStandardMaterial({
      name: 'Cabinet_Outer_Titanium',
      color: '#cccccc',
      opacity: 1,
      transparent: false,
      depthWrite: true,
    })
    const shell = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), origMat)
    shell.name = 'Cabinet_Housing'
    root.add(shell)

    const pkg = parseModelEffectPackage(sampleRawPackage())
    const styledConfig = normalizeTwinConfig({
      parts: [
        {
          id: 'p-shell',
          name: '外壳',
          nodes: ['Cabinet_Housing'],
          look: { opacity: 0.9 },
        },
      ],
    })
    const index = buildNodeIndex(root)
    const parts = new PartsLayer(null)

    parts.build(index, styledConfig.parts)
    const clone1 = shell.material
    expect(clone1).not.toBe(origMat)
    const clone1Dispose = vi.spyOn(clone1, 'dispose')

    const themeCtrl = new ModelThemeController(root, pkg.themes, pkg.xray)
    parts.build(index, styledConfig.parts)
    const clone2 = shell.material
    expect(clone2).not.toBe(clone1)
    expect(clone1Dispose).toHaveBeenCalledTimes(1)

    themeCtrl.applyTheme('cyber')
    themeCtrl.setXray(true)
    expect(themeCtrl.materialsNamed('Cabinet_Outer_Titanium')).toEqual([clone2])
    expect(clone2.color.getHexString()).toBe('1b3554')
    expect(clone2.bumpMap).not.toBeNull()
    expect(clone2.transparent).toBe(true)
    expect(clone2.opacity).toBeCloseTo(0.16)

    parts.build(index, styledConfig.parts)
    parts.applyAppearance()
    const clone3 = shell.material
    const brushed = clone3.bumpMap
    expect(brushed).not.toBeNull()
    expect(clone3.opacity).toBeCloseTo(0.16)
    const brushedDispose = vi.spyOn(brushed as THREE.Texture, 'dispose')

    themeCtrl.dispose()
    expect(brushedDispose).toHaveBeenCalledTimes(1)
    expect(clone3.bumpMap).toBeNull()
    expect(clone3.opacity).toBeCloseTo(0.9)

    parts.dispose()
    expect(shell.material).toBe(origMat)
    expect(origMat.bumpMap).toBeNull()
    expect(origMat.opacity).toBe(1)
    expect(origMat.transparent).toBe(false)
    expect(origMat.depthWrite).toBe(true)
  })

  /** 验证帧循环复用系统减动效偏好监听并初始化匹配场景，不在每帧重复查询媒体特性。 */
  it('构造时匹配默认工况并事件驱动监听减动效，update 帧循环不再调用 matchMedia 且销毁解绑', () => {
    const { root, pulley } = makeFakeModel()
    const raw = sampleRawPackage()
    raw.scenarios = [
      {
        key: 'running',
        label: '运行中',
        color: '#10b981',
        all: [{ var: 'fanFrequency', op: 'gt', value: 1 }],
        layerOverrides: { airflow: false },
      },
    ]
    let matches = false
    const listeners = new Set<() => void>()
    const addEventListener = vi.fn((_ev: string, fn: () => void) => {
      listeners.add(fn)
    })
    const removeEventListener = vi.fn((_ev: string, fn: () => void) => {
      listeners.delete(fn)
    })
    const fakeQuery = {
      get matches() {
        return matches
      },
      media: '(prefers-reduced-motion: reduce)',
      onchange: null,
      addEventListener,
      removeEventListener,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList
    const matchMediaSpy = vi.fn(() => fakeQuery)
    vi.stubGlobal('window', { matchMedia: matchMediaSpy })
    try {
      const pkg = parseModelEffectPackage(raw)
      const runtime = new ModelEffectRuntime(pkg, root)
      expect(runtime.activeScenario()?.key).toBe('running')
      expect(
        runtime.group.getObjectByName('effect-layer-airflow')?.visible,
      ).toBe(false)
      expect(matchMediaSpy).toHaveBeenCalledTimes(1)
      expect(addEventListener).toHaveBeenCalledWith(
        'change',
        expect.any(Function),
      )

      runtime.update(0.05)
      const fullStep = Math.abs(pulley.rotation.z)
      expect(fullStep).toBeGreaterThan(0)
      for (let i = 0; i < 5; i += 1) runtime.update(0.05)
      expect(matchMediaSpy).toHaveBeenCalledTimes(1)

      pulley.rotation.z = 0
      matches = true
      for (const fn of listeners) fn()
      runtime.update(0.05)
      expect(Math.abs(pulley.rotation.z)).toBeCloseTo(fullStep * 0.25, 4)

      runtime.dispose()
      expect(removeEventListener).toHaveBeenCalledWith(
        'change',
        expect.any(Function),
      )
      expect(listeners.size).toBe(0)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
