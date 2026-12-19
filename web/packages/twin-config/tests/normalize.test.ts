/**
 * @fileoverview 锁住归一化的三条契约：缺字段给缺省、非法值丢弃而不抛、结果幂等。
 * 幂等是绑定行对齐的前提——归一化跑两遍会挪动实体下标的话，
 * 编辑器派生的 `anchorValues[i]` 与运行时读的第 i 个锚点就不是同一个了。
 */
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

/** 只置基线显隐的一份规则。 */
function shown(visible: boolean): TwinVisibilityRule {
  return { visible, hideBelow: null, hideAbove: null, fade: null }
}

/** 一份什么都没配的模型：缺省即「不叠任何东西」。 */
const EMPTY_MODEL: TwinModelRef = {
  asset: '',
  // 存量配置没有这个字段，缺省必须落在原件上——给成别的档，既有大屏会在这次
  // 发布之后集体去取一份可能还不存在的派生件
  variant: 'original',
  scale: 1,
  position: [0, 0, 0],
  rotation: [0, 0, 0],
  // 缺省是模型原点：那时基准原点就是世界原点，读数与这个字段出现之前一模一样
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

describe('normalizeTwinConfig 的缺省', () => {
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

  it('非对象输入按空配置处理而不是抛错', () => {
    expect(normalizeTwinConfig('nope').parts).toEqual([])
    expect(normalizeTwinConfig(42).version).toBe(TWIN_CONFIG_VERSION)
  })

  it('版本号一律盖成当前格式版本', () => {
    expect(normalizeTwinConfig({ version: 99 }).version).toBe(
      TWIN_CONFIG_VERSION,
    )
  })
})

describe('normalizeTwinConfig 的模型引用', () => {
  it('只收 asset: 前缀的素材引用', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).model.asset).toBe(
      'asset:0198f0f1-2f4c-7bbb-9f0d-3a2b1c4d5e6f',
    )
    expect(
      normalizeTwinConfig({ model: { asset: 'https://x/a.glb' } }).model.asset,
    ).toBe('')
  })

  it('非有限的缩放与坐标分量落回缺省', () => {
    const model = normalizeTwinConfig(MESSY_CONFIG).model
    expect(model.scale).toBe(1)
    expect(model.position).toEqual([1, 0, 0])
    expect(model.rotation).toEqual([0, 0, 0])
  })

  it('缩放夹在可用区间内', () => {
    expect(normalizeTwinConfig({ model: { scale: 0 } }).model.scale).toBe(0.001)
    expect(normalizeTwinConfig({ model: { scale: 1e9 } }).model.scale).toBe(
      1000,
    )
  })

  it('背景色只认 hex 与 token 两种形状', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).model.background).toBe(
      '--surface-base',
    )
    expect(
      normalizeTwinConfig({ model: { background: 'red' } }).model.background,
    ).toBe('')
  })

  it('autoRotate 只认布尔真', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).model.autoRotate).toBe(false)
    expect(
      normalizeTwinConfig({ model: { autoRotate: true } }).model.autoRotate,
    ).toBe(true)
  })
})

describe('normalizeTwinConfig 的实体', () => {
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
        // 老写法 `visible: false` 仍然读得进来：存量手写配置不该一升级就全亮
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

  it('非对象的部件与锚点条目一并丢掉', () => {
    expect(normalizeTwinConfig({ parts: ['x', 3, null] }).parts).toEqual([])
    expect(normalizeTwinConfig({ anchors: [[]] }).anchors).toEqual([])
  })

  it('文件夹剔掉非法夹与悬空成员，跨夹重复取先见者', () => {
    expect(normalizeTwinConfig(MESSY_CONFIG).folders).toEqual([
      { id: 'f-keep', kind: 'anchors', name: '温度', itemIds: ['a-1'] },
      { id: 'fold-3', kind: 'anchors', name: '', itemIds: ['anchor-1'] },
    ])
  })
})

describe('部件点击取景', () => {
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

describe('部件详情模型取景', () => {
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

describe('normalizeTwinConfig 的幂等', () => {
  it('归一化跑两遍与跑一遍结果相同', () => {
    const once = normalizeTwinConfig(MESSY_CONFIG)
    expect(normalizeTwinConfig(once)).toEqual(once)
  })

  it('归一化跑三遍仍不漂', () => {
    const once = normalizeTwinConfig(MESSY_CONFIG)
    expect(normalizeTwinConfig(normalizeTwinConfig(once))).toEqual(once)
  })

  it('结果里没有 undefined，JSON 往返也不变形', () => {
    const once = normalizeTwinConfig(MESSY_CONFIG)
    const roundTripped: unknown = JSON.parse(JSON.stringify(once))
    expect(roundTripped).toEqual(once)
  })
})

describe('部件自转默认值', () => {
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
