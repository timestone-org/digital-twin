/** @fileoverview 模型特效前端 API 解析、变量对账与视点换算单测。 */
import type { ModelEffectVariable } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { parseModelEffectFile } from '@/api/assets'
import { toModelEffect } from '@/api/assetsWire'
import {
  buildCamerasFromPresets,
  defaultScalarOf,
  syncEffectVariableControls,
} from '@/pages/TwinEditor/scripts/effectHelpers'
import {
  provideTwinEffectSimulation,
  useTwinEffectSimulation,
} from '@/pages/TwinEditor/scripts/effectSimulation'
import { computed, defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'

/** 验证模型特效协议解析与文件校验。 */
describe('toModelEffect 与 parseModelEffectFile', () => {
  /** 验证服务端出参正确转换为前端模型特效对象。 */
  it('将服务端蛇形出参解析为完整的 ModelEffect 对象', () => {
    const parsed = toModelEffect({
      id: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      asset_id: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e60',
      name: 'AHU-01 全息特效',
      description: '空调特效包',
      schema_version: 1,
      size_bytes: 1234,
      checksum: 'abc123',
      created_at: '2026-12-15T00:00:00Z',
      updated_at: '2026-12-15T00:00:00Z',
      created_by: 'admin',
      manifest: {
        variables: [
          {
            key: 'fanFrequency',
            label: '送风机频率',
            unit: 'Hz',
            kind: 'number',
            default_value: 45,
            min: 0,
            max: 60,
            step: 1,
          },
        ],
        themes: [{ key: 'cyber', label: '赛博蓝', swatch: '#00d2ff' }],
        layers: [
          {
            key: 'airflow',
            label: '流体风道',
            kind: 'airflow',
            default_enabled: true,
          },
        ],
        has_xray: true,
        camera_presets: [
          {
            key: 'hero',
            label: '全景展示',
            position: [0, 4, 12],
            target: [0, 2, 0],
            fov: 42,
          },
        ],
        scenarios: [
          {
            key: 'cooling',
            label: '表冷制冷',
            color: '#00d8ff',
            description: '表冷阀开启降温',
            preset_values: { fanFrequency: 45, coolingValve: 60 },
          },
        ],
      },
    })
    expect(parsed.name).toBe('AHU-01 全息特效')
    expect(parsed.manifest.hasXray).toBe(true)
    expect(parsed.manifest.variables[0]?.defaultValue).toBe(45)
    expect(parsed.manifest.cameraPresets[0]?.label).toBe('全景展示')
    expect(parsed.manifest.scenarios).toHaveLength(1)
    expect(parsed.manifest.scenarios[0]?.presetValues).toEqual({
      fanFrequency: 45,
      coolingValve: 60,
    })
  })

  /** 验证缺少场景配置时回退为空数组。 */
  it('manifest 缺少 scenarios 时安全回退为空数组', () => {
    const parsed = toModelEffect({
      id: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
      asset_id: '0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e60',
      name: '兼容包',
      description: '',
      schema_version: 1,
      size_bytes: 100,
      checksum: 'abc',
      created_at: '2026-12-15T00:00:00Z',
      updated_at: '2026-12-15T00:00:00Z',
      created_by: 'admin',
      manifest: {},
    })
    expect(parsed.manifest.scenarios).toEqual([])
  })

  /** 验证上传文件校验能够接受合法定义并拒绝异常内容与边界值。 */
  it('校验上传的 JSON 文件并拒绝非法版本或坏 JSON', async () => {
    const good = new File(
      [JSON.stringify({ schemaVersion: 1, name: '空调1特效', variables: [] })],
      'ahu.effect.json',
      { type: 'application/json' },
    )
    const parsed = await parseModelEffectFile(good)
    expect(parsed.name).toBe('空调1特效')

    const badJson = new File(['{bad'], 'broken.json')
    await expect(parseModelEffectFile(badJson)).rejects.toThrow(/JSON/)

    const badVer = new File([JSON.stringify({ schemaVersion: 9 })], 'v9.json')
    await expect(parseModelEffectFile(badVer)).rejects.toThrow(/schemaVersion/)

    const emptyFile = new File([], 'empty.json')
    await expect(parseModelEffectFile(emptyFile)).rejects.toThrow(/为空/)

    const arrayJson = new File(['[]'], 'arr.json')
    await expect(parseModelEffectFile(arrayJson)).rejects.toThrow(/JSON 对象/)

    const bigFile = new File(['{}'], 'huge.json')
    Object.defineProperty(bigFile, 'size', { value: 3 * 1024 * 1024 })
    await expect(parseModelEffectFile(bigFile)).rejects.toThrow(/2 MiB/)

    const namedFallback = await parseModelEffectFile(
      new File([JSON.stringify({ schemaVersion: 1 })], 'fan.effect.json'),
    )
    expect(namedFallback.name).toBe('fan')

    const edge = toModelEffect({
      id: 'e2',
      asset_id: 'a2',
      name: '边界',
      description: '',
      schema_version: 2,
      size_bytes: 10,
      checksum: 'x',
      created_at: '',
      updated_at: '',
      created_by: 'me',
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
        themes: [{ key: 't1', label: '主题1', swatch: '#00d2ff' }],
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
            default_enabled: true,
          },
        ],
        camera_presets: [
          {
            key: 'cam1',
            label: '视角1',
            position: [0, 0, 10],
            target: [0, 0, 0],
            fov: 42,
          },
        ],
        scenarios: [
          {
            key: 's1',
            label: '工况1',
            color: '#00e5ff',
            preset_values: { ok: 1 },
          },
        ],
      },
    })
    expect(edge.schemaVersion).toBe(2)
    expect(edge.manifest.variables.map((v) => v.key)).toEqual([
      'modeEnum',
      'flag',
    ])
    expect(edge.manifest.variables[0]?.options).toEqual([
      { value: 'auto', label: '自动' },
    ])
    expect(edge.manifest.variables[1]?.defaultValue).toBe(false)
    expect(edge.manifest.themes[0]?.swatch).toBe('#00d2ff')
    expect(edge.manifest.layers.map((l) => l.kind)).toEqual([
      'thermal',
      'mechanics',
      'holoFloor',
    ])
    expect(edge.manifest.cameraPresets[0]?.fov).toBe(42)
    expect(edge.manifest.scenarios[0]?.presetValues).toEqual({ ok: 1 })
  })
})

/** 验证特效模拟通道读写与默认标量换算。 */
describe('effectSimulation 与标量兜底', () => {
  /** 验证标量兜底值解析以及模拟覆盖通道的注入、更新和清空。 */
  it('defaultScalarOf 兼容字符串数字与非法文本，simulation 通道支持读写清空', () => {
    expect(
      defaultScalarOf({
        key: 'k',
        label: 'k',
        unit: '',
        kind: 'enum',
        defaultValue: '24.5',
        min: null,
        max: null,
        step: null,
        description: '',
        options: [],
      }),
    ).toBe(24.5)
    expect(
      defaultScalarOf({
        key: 'k2',
        label: 'k2',
        unit: '',
        kind: 'enum',
        defaultValue: 'not-num',
        min: null,
        max: null,
        step: null,
        description: '',
        options: [],
      }),
    ).toBe(0)

    let outside: ReturnType<typeof useTwinEffectSimulation> = null
    let calledOutside = false
    mount(
      defineComponent({
        /** 在无提供者环境下读取模拟通道。 */
        setup() {
          outside = useTwinEffectSimulation()
          calledOutside = true
          return () => null
        },
      }),
    )
    expect(calledOutside).toBe(true)
    expect(outside).toBeNull()

    const simHolder: {
      inside: ReturnType<typeof useTwinEffectSimulation>
    } = { inside: null }
    const Child = defineComponent({
      /** 在提供者子树内获取模拟通道引用。 */
      setup() {
        simHolder.inside = useTwinEffectSimulation()
        return () => null
      },
    })
    mount(
      defineComponent({
        /** 挂载模拟通道提供者并渲染子组件。 */
        setup() {
          provideTwinEffectSimulation(computed(() => ({ fanFrequency: 40 })))
          return () => h(Child)
        },
      }),
    )
    expect(simHolder.inside).not.toBeNull()
    simHolder.inside?.setVar('fanFrequency', 50)
    simHolder.inside?.setVar('fanFrequency', Number.NaN)
    expect(simHolder.inside?.overrides.value).toEqual({ fanFrequency: 50 })
    simHolder.inside?.applyPreset({ coolingValve: 60 })
    expect(simHolder.inside?.overrides.value).toEqual({ coolingValve: 60 })
    simHolder.inside?.clear()
    expect(simHolder.inside?.overrides.value).toEqual({})
  })
})

/** 验证特效变量控制规则同步与视点预设换算。 */
describe('effectHelpers', () => {
  /** 验证变量同步保留既有绑定并为新增变量补齐默认规则。 */
  it('syncEffectVariableControls 保留已有绑定并补齐新变量默认规则', () => {
    const vars: ModelEffectVariable[] = [
      {
        key: 'fanFrequency',
        label: '频率',
        unit: 'Hz',
        kind: 'number',
        defaultValue: 45,
        min: 0,
        max: 60,
        step: 1,
        description: '',
        options: [],
      },
      {
        key: 'faultState',
        label: '故障',
        unit: '',
        kind: 'boolean',
        defaultValue: false,
        min: 0,
        max: 1,
        step: 1,
        description: '',
        options: [],
      },
    ]
    const next = syncEffectVariableControls(vars, [
      {
        key: 'fanFrequency',
        label: '',
        unit: '',
        min: null,
        max: null,
        mode: 'point',
        staticValue: 45,
        scale: 1,
        offset: 0,
        fallback: 0,
      },
    ])
    expect(next[0]).toMatchObject({
      key: 'fanFrequency',
      label: '频率',
      unit: 'Hz',
      min: 0,
      max: 60,
      mode: 'point',
    })
    expect(next[1]).toEqual({
      key: 'faultState',
      label: '故障',
      unit: '',
      min: 0,
      max: 1,
      mode: 'default',
      staticValue: 0,
      scale: 1,
      offset: 0,
      fallback: 0,
    })
    const firstVar = vars[0]
    expect(firstVar).toBeDefined()
    if (firstVar !== undefined) expect(defaultScalarOf(firstVar)).toBe(45)
  })

  /** 验证视点预设换算为世界坐标并按名称去重。 */
  it('buildCamerasFromPresets 将局部视点按模型缩放和平移换算到世界坐标并去重', () => {
    const config = normalizeTwinConfig({
      model: { scale: 100, position: [103.07, 268.41, -245.28] },
      cameras: [
        {
          id: 'c1',
          name: '已有视点',
          position: [0, 0, 0],
          target: [0, 0, 0],
          fov: 45,
        },
      ],
    })
    const added = buildCamerasFromPresets(
      [
        {
          key: 'exist',
          label: '已有视点',
          position: [0, 0, 0],
          target: [0, 0, 0],
          fov: 45,
        },
        {
          key: 'hero',
          label: '全景展示',
          position: [0, 4.5, 12],
          target: [0, 2, 0],
          fov: 42,
        },
      ],
      config.model,
      config.cameras,
    )
    expect(added).toHaveLength(1)
    expect(added[0]?.name).toBe('全景展示')
    expect(added[0]?.position[0]).toBeCloseTo(103.07)
    expect(added[0]?.position[1]).toBeCloseTo(718.41)
    expect(added[0]?.position[2]).toBeCloseTo(954.72)
  })
})
