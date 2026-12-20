/** @fileoverview 孪生总配置归一化的默认值、非法值清洗与幂等性测试。 */
import { describe, expect, it } from 'vitest'

import { TWIN_CONFIG_VERSION } from '../src/constants'
import { normalizeTwinConfig } from '../src/normalize'
import { NO_CLICK_LIMIT } from '../src/normalizeRules'
import {
  DEFAULT_PART_CLICK,
  DEFAULT_PART_DETAIL,
  DEFAULT_PART_LOOK,
} from '../src/normalizeParts'
import {
  DEFAULT_ROAM_TOUR_IDLE_DELAY_MS,
  DEFAULT_ROAM_TOUR_PAUSE_MS,
  DEFAULT_ROAM_TOUR_SEGMENT_MS,
} from '../src/normalizeScene'
import type { TwinModelRef, TwinVisibilityRule } from '../src/types'

/**
 * 构造仅指定基础可见性的规则对象。
 * @param visible 基础可见性开关
 */
function shown(visible: boolean): TwinVisibilityRule {
  return { visible, hideBelow: null, hideAbove: null, fade: null }
}

// 默认空模型配置
const EMPTY_MODEL: TwinModelRef = {
  asset: '',
  variant: 'original',
  scale: 1,
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  coordFrame: 'model',
  autoRotate: false,
  background: '',
  showGroundGrid: false,
  originalMaterials: false,
  animations: { enabled: false, clips: [], speed: 1, controls: [] },
  sceneEffects: {
    starfield: { enabled: false, density: 1, speed: 1, nebula: false },
    pedestal: {
      enabled: false,
      color: '#00d5ff',
      ring: true,
      grid: true,
      gradientGround: true,
      contactShadow: true,
      reflection: 'none',
      radius: 1.6,
    },
    lightColumn: {
      enabled: false,
      mode: 'dome',
      color: '#00d5ff',
      intensity: 1,
      speed: 1,
      height: 1.15,
      rise: 'loop',
    },
  },
  effect: {
    enabled: false,
    effectId: '',
    theme: '',
    xray: false,
    layerOverrides: {},
    showControls: false,
    variables: [],
  },
}

// 包含异常与冗余字段的测试输入配置
const MESSY_CONFIG = {
  version: 99,
  model: {
    asset: '  asset:0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f  ',
    scale: Number.NaN,
    position: [1, 'x', Number.POSITIVE_INFINITY],
    rotation: 'nope',
    autoRotate: 'yes',
    background: 'var(--Surface-Base)',
  },
  parts: [
    null,
    { name: ' 主机 ', nodes: [' pump ', 'pump', '', 7] },
    { id: 'p-fan', visible: false },
  ],
  anchors: [
    { id: ' a-1 ', position: [1, 2, 3], label: ' 出口 ', unit: '℃' },
    { decimals: '2.6' },
    'not-an-object',
  ],
  cameras: [
    { id: ' c-1 ', position: [1, 2, 3], fov: 999, isDefault: true },
    { fov: 'wide' },
    null,
  ],
  viewpoints: { enabled: true, mode: 'nonsense', items: [' c-1 ', ''] },
  folders: [
    null,
    { kind: 'nonsense', itemIds: [' a-1 '] },
    {
      id: ' f-keep ',
      kind: 'anchors',
      name: ' 温度 ',
      itemIds: [' a-1 ', 'ghost', 'a-1'],
    },
    { kind: 'anchors', itemIds: ['a-1', 'anchor-1'] },
  ],
}

/** 验证孪生总配置缺省值与非法根输入处理。 */
describe('normalizeTwinConfig 的缺省', () => {
  /** 验证空输入返回完整的默认可渲染配置。 */
  it('完全没有输入时给出一份可渲染的空配置', () => {
    expect(normalizeTwinConfig(undefined)).toEqual({
      version: TWIN_CONFIG_VERSION,
      model: EMPTY_MODEL,
      parts: [],
      anchors: [],
      cameras: [],
      viewpoints: {
        enabled: false,
        mode: 'buttons',
        keyboard: false,
        dropdownWidth: null,
        menuWidth: null,
        items: [],
      },
      roamTour: {
        enabled: false,
        autoplay: false,
        idleAutoplay: false,
        idleAutoplayDelayMs: DEFAULT_ROAM_TOUR_IDLE_DELAY_MS,
        loop: true,
        showControls: true,
        items: [],
        segmentMs: DEFAULT_ROAM_TOUR_SEGMENT_MS,
        pauseMs: DEFAULT_ROAM_TOUR_PAUSE_MS,
        segmentSettings: {},
      },
      panels: [],
      arrows: [],
      flows: [],
      folders: [],
    })
  })

  /** 验证非对象根输入按空配置处理。 */
  it('非对象输入按空配置处理而不是抛错', () => {
    expect(normalizeTwinConfig('nope').parts).toEqual([])
    expect(normalizeTwinConfig(42).version).toBe(TWIN_CONFIG_VERSION)
  })

  /** 验证版本号统一归一为当前版本。 */
  it('版本号一律盖成当前格式版本', () => {
    expect(normalizeTwinConfig({ version: 99 }).version).toBe(
      TWIN_CONFIG_VERSION,
    )
  })
})

/** 验证模型引用、缩放、变换与背景色的归一化规则。 */
describe('normalizeTwinConfig 的模型引用', () => {
  /** 验证仅接受带素材前缀的模型引用。 */
  it('只收 asset: 前缀的素材引用', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).model.asset).toBe(
      'asset:0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
    )
    expect(
      normalizeTwinConfig({ model: { asset: 'https://x/a.glb' } }).model.asset,
    ).toBe('')
  })

  /** 验证非有限数值的缩放与坐标分量回落默认值。 */
  it('非有限的缩放与坐标分量落回缺省', () => {
    const model = normalizeTwinConfig(MESSY_CONFIG).model
    expect(model.scale).toBe(1)
    expect(model.position).toEqual([1, 0, 0])
    expect(model.rotation).toEqual([0, 0, 0])
  })

  /** 验证模型缩放倍率被夹取到合法范围。 */
  it('缩放夹在可用区间内', () => {
    expect(normalizeTwinConfig({ model: { scale: 0 } }).model.scale).toBe(0.001)
    expect(normalizeTwinConfig({ model: { scale: 1e9 } }).model.scale).toBe(
      1000,
    )
  })

  /** 验证背景色仅接受十六进制或令牌格式。 */
  it('背景色只认 hex 与 token 两种形状', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).model.background).toBe(
      '--surface-base',
    )
    expect(
      normalizeTwinConfig({ model: { background: 'red' } }).model.background,
    ).toBe('')
  })

  /** 验证自动旋转开关仅识别布尔真值。 */
  it('autoRotate 只认布尔真', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).model.autoRotate).toBe(false)
    expect(
      normalizeTwinConfig({ model: { autoRotate: true } }).model.autoRotate,
    ).toBe(true)
  })
})

/** 验证部件、锚点与文件夹列表的清洗与归一化规则。 */
describe('normalizeTwinConfig 的实体', () => {
  /** 验证丢弃非对象部件并按原始下标生成标识。 */
  it('丢掉非对象条目，幸存者的铸造 id 仍带原始下标', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).parts).toEqual([
      {
        id: 'part-1',
        name: '主机',
        parentId: '',
        nodes: ['pump'],
        visibility: shown(true),
        look: DEFAULT_PART_LOOK,
        tint: null,
        effect: null,
        clickDistance: NO_CLICK_LIMIT,
        click: DEFAULT_PART_CLICK,
        detail: DEFAULT_PART_DETAIL,
      },
      {
        id: 'p-fan',
        name: '',
        parentId: '',
        nodes: [],
        visibility: shown(false),
        look: DEFAULT_PART_LOOK,
        tint: null,
        effect: null,
        clickDistance: NO_CLICK_LIMIT,
        click: DEFAULT_PART_CLICK,
        detail: DEFAULT_PART_DETAIL,
      },
    ])
  })

  /** 验证锚点小数位取整夹取与默认值。 */
  it('锚点小数位四舍五入并夹进上限，缺省为不定位数', () => {
    const anchors = normalizeTwinConfig(MESSY_CONFIG).anchors
    expect(anchors[0]).toEqual({
      id: 'a-1',
      name: '',
      position: [1, 2, 3],
      label: '出口',
      unit: '℃',
      decimals: null,
      visibility: shown(true),
    })
    expect(anchors[1]?.decimals).toBe(3)
    expect(
      normalizeTwinConfig({ anchors: [{ decimals: 99 }] }).anchors[0]?.decimals,
    ).toBe(10)
  })

  /** 验证锚点告警值的类型过滤与字符串归一化。 */
  it('锚点 alertValue 接受有限数字与布尔值并归一为幂等字符串', () => {
    const config = normalizeTwinConfig({
      anchors: [
        { id: 'a-num', alertValue: 1 },
        { id: 'a-zero', alertValue: 0 },
        { id: 'a-bool', alertValue: true },
        { id: 'a-false', alertValue: false },
        { id: 'a-nan', alertValue: Number.NaN },
        { id: 'a-inf', alertValue: Number.POSITIVE_INFINITY },
      ],
    })
    expect(config.anchors.map((a) => a.alertValue)).toEqual([
      '1',
      '0',
      'true',
      'false',
      undefined,
      undefined,
    ])
    expect(normalizeTwinConfig(config)).toEqual(config)
  })

  /** 验证非对象部件与锚点条目被丢弃。 */
  it('非对象的部件与锚点条目一并丢掉', () => {
    expect(normalizeTwinConfig({ parts: ['x', 3, null] }).parts).toEqual([])
    expect(normalizeTwinConfig({ anchors: [[]] }).anchors).toEqual([])
  })

  /** 验证文件夹过滤非法夹、悬空成员并跨夹去重。 */
  it('文件夹剔掉非法夹与悬空成员，跨夹重复取先见者', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).folders).toEqual([
      { id: 'f-keep', kind: 'anchors', name: '温度', itemIds: ['a-1'] },
      { id: 'fold-3', kind: 'anchors', name: '', itemIds: ['anchor-1'] },
    ])
  })
})

/** 验证部件点击取景来源推导与序列化往返保留。 */
describe('部件点击取景', () => {
  /** 验证缺少显式来源时按已有取景推导来源类型。 */
  it.each([
    { view: null, expected: 'camera' },
    { view: { position: [3, 4, 5] }, expected: 'snapshot' },
  ])('旧配置按已有取景推导来源 $expected', ({ view, expected }) => {
    const part = normalizeTwinConfig({
      parts: [{ click: { view, cameraId: 'overview' } }],
    }).parts[0]

    expect(part?.click).toMatchObject({
      viewSource: expected,
      cameraId: 'overview',
    })
  })

  /** 验证显式选择预设视点时序列化往返保留来源与快照。 */
  it('明确选择预设视点时保留快照，保存后来源不被旧优先级覆盖', () => {
    const view = { position: [3, 4, 5], target: [0, 0, 0], fov: 30 }
    const config = normalizeTwinConfig({
      parts: [
        {
          click: {
            near: 'view',
            viewSource: 'camera',
            view,
            cameraId: 'overview',
          },
        },
      ],
    })
    const saved: unknown = JSON.parse(JSON.stringify(config))

    expect(normalizeTwinConfig(saved).parts[0]?.click).toMatchObject({
      viewSource: 'camera',
      view,
      cameraId: 'overview',
    })
  })

  /** 验证点击取景在序列化往返后保留动作、视点与快照。 */
  it('普通点击取景序列化往返后保留动作、视点与快照，距离分界仍为空', () => {
    const click = {
      near: 'view',
      far: 'none',
      cameraId: 'overview',
      view: { position: [3, 4, 5], target: [0, 0, 0], fov: 30 },
    }
    const config = normalizeTwinConfig({ parts: [{ id: 'pump', click }] })
    const saved: unknown = JSON.parse(JSON.stringify(config))
    const part = normalizeTwinConfig(saved).parts[0]

    expect(part?.click).toEqual({ ...click, viewSource: 'snapshot' })
    expect(part?.clickDistance.farThreshold).toBeNull()
    expect(part?.detail.fields).toEqual([])
  })
})

/** 验证部件详情独立取景的归一化与容错规则。 */
describe('部件详情模型取景', () => {
  /** 验证详情取景与点击取景在序列化往返后独立保留。 */
  it('序列化并重新归一化后保留独立取景，远距点击取景各自保存', () => {
    const view = { position: [13, 4, 12], target: [11, 1, -2], fov: 67 }
    const clickView = { position: [20, 10, 20], target: [0, 0, 0], fov: 45 }
    const config = normalizeTwinConfig({
      parts: [{ id: 'pump', detail: { view }, click: { view: clickView } }],
    })
    const saved: unknown = JSON.parse(JSON.stringify(config))
    const part = normalizeTwinConfig(saved).parts[0]

    expect(part?.detail.view).toEqual(view)
    expect(part?.click.view).toEqual(clickView)
  })

  /** 验证缺失或退化取景快照回退为空值。 */
  it.each([
    undefined,
    null,
    'no-view',
    {},
    { position: '1,2,3', target: [0, 0, 0] },
    { position: [1, 2], target: [0, 0, 0] },
    { position: [1, 2, 3, 4], target: [0, 0, 0] },
    { position: [Number.NaN, 1, 2], target: [0, 0, 0] },
    { position: [1, 2, 3], target: [0, Number.POSITIVE_INFINITY, 0] },
    { position: [1, 2, 3], target: [1, 2, 3] },
    { position: [1, 2, 3], target: [1, 2, 3.00000001] },
  ])('缺少或不可用的取景 %j 回退自动取景', (view) => {
    const part = normalizeTwinConfig({ parts: [{ detail: { view } }] }).parts[0]

    expect(part?.detail.view).toBeNull()
  })

  /** 验证详情取景视野与视点使用一致的夹取区间。 */
  it.each([
    { fov: undefined, expected: 45 },
    { fov: 0, expected: 1 },
    { fov: 180, expected: 179 },
  ])('详情视野 $fov 与视点采用相同合法区间', ({ fov, expected }) => {
    const part = normalizeTwinConfig({
      parts: [
        { detail: { view: { position: [1, 2, 3], target: [0, 0, 0], fov } } },
      ],
    }).parts[0]

    expect(part?.detail.view?.fov).toBe(expected)
  })

  /** 验证数字字符串形式的坐标与视野收敛为有限数。 */
  it('坐标数字字符串按视点坐标相同口径收敛成有限数', () => {
    const part = normalizeTwinConfig({
      parts: [
        {
          detail: {
            view: {
              position: ['1', '2', '3'],
              target: ['0', '0', '0'],
              fov: '60',
            },
          },
        },
      ],
    }).parts[0]

    expect(part?.detail.view).toEqual({
      position: [1, 2, 3],
      target: [0, 0, 0],
      fov: 60,
    })
  })
})

/** 验证孪生总配置多次归一化及序列化往返幂等。 */
describe('normalizeTwinConfig 的幂等', () => {
  /** 验证连续归一化两次结果相等。 */
  it('归一化跑两遍与跑一遍结果相同', () => {
    const once = normalizeTwinConfig(MESSY_CONFIG)
    expect(normalizeTwinConfig(once)).toEqual(once)
  })

  /** 验证连续归一化三次结果相等。 */
  it('归一化跑三遍仍不漂', () => {
    const once = normalizeTwinConfig(MESSY_CONFIG)
    expect(normalizeTwinConfig(normalizeTwinConfig(once))).toEqual(once)
  })

  /** 验证归一化结果可无损进行 JSON 往返序列化。 */
  it('结果里没有 undefined，JSON 往返也不变形', () => {
    const once = normalizeTwinConfig(MESSY_CONFIG)
    const roundTripped: unknown = JSON.parse(JSON.stringify(once))
    expect(roundTripped).toEqual(once)
  })
})

/** 验证部件详情自转开关的默认值与显式配置。 */
describe('部件自转默认值', () => {
  /** 验证未配置自转时默认关闭并保留显式开关。 */
  it('未配置自转时默认关闭，显式开关按配置保留', () => {
    const config = normalizeTwinConfig({
      parts: [
        { id: 'default' },
        { id: 'empty', detail: {} },
        { id: 'enabled', detail: { autoRotate: true } },
        { id: 'disabled', detail: { autoRotate: false } },
      ],
    })
    expect(config.parts.map((part) => part.detail.autoRotate)).toEqual([
      false,
      false,
      true,
      false,
    ])
  })
})
