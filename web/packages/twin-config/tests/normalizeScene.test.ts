/** @fileoverview 场景层归一化（模型摆放、动画、特效、视点、默认机位与切换控件）测试。 */
import { describe, expect, it } from 'vitest'

import { defaultCameraOf } from '../src/cameraSelect'
import {
  DEFAULT_CAMERA_FOV,
  MAX_CAMERA_FOV,
  MIN_CAMERA_FOV,
  normalizeCamera,
  normalizeModel,
  normalizeViewpoints,
} from '../src/normalizeScene'
import type { TwinCamera } from '../src/types'

/**
 * 归一化单个视点配置并断言结果非空。
 * @param raw 原始视点配置
 */
function camera(raw: unknown): TwinCamera {
  const built = normalizeCamera(raw, 0)
  if (built === null) throw new Error('这份输入本该归一出一个视点')
  return built
}

/** 验证模型引用、缩放、坐标基准与开关的归一化规则。 */
describe('模型摆放', () => {
  /** 验证仅接受带素材前缀的模型引用。 */
  it('只认 asset: 引用，别的写法一律当成没挑模型', () => {
    expect(normalizeModel({ asset: 'https://cdn/a.glb' }).asset).toBe('')
    expect(normalizeModel({ asset: '  asset:x ' }).asset).toBe('asset:x')
  })

  /** 验证模型缩放倍率夹取到合法正值区间。 */
  it('缩放夹进区间，0 与负数不许落到模型根上', () => {
    expect(normalizeModel({ scale: 0 }).scale).toBe(0.001)
    expect(normalizeModel({ scale: -5 }).scale).toBe(0.001)
    expect(normalizeModel({ scale: 1e9 }).scale).toBe(1000)
  })

  /** 验证坐标基准默认值与未知取值回落。 */
  it('坐标基准缺省是模型原点，认不出来的取值也落回它', () => {
    expect(normalizeModel({}).coordFrame).toBe('model')
    expect(normalizeModel({ coordFrame: 'centre' }).coordFrame).toBe('model')
    expect(normalizeModel({ coordFrame: 'center' }).coordFrame).toBe('center')
  })

  /** 验证地面网格与原始材质开关默认关闭。 */
  it('两个开关缺省关：地面网格与原始材质都是显式选项', () => {
    const model = normalizeModel({})
    expect(model.showGroundGrid).toBe(false)
    expect(model.originalMaterials).toBe(false)
  })
})

/** 验证内置动画配置归一化规则。 */
describe('内置动画', () => {
  /** 验证动画默认关闭且剪辑列表为空。 */
  it('缺省不播，空 clips 表示全播', () => {
    const animations = normalizeModel({}).animations
    expect(animations).toEqual({
      enabled: false,
      clips: [],
      speed: 1,
      controls: [],
    })
  })

  /** 验证动画速度支持负向倒放并夹取到上下限。 */
  it('倒放是合法的，但速度有上下限', () => {
    /**
     * 读取归一化后的动画播放速度。
     * @param speed 原始速度输入
     */
    const speedOf = (speed: unknown): number =>
      normalizeModel({ animations: { speed } }).animations.speed
    expect(speedOf(-1)).toBe(-1)
    expect(speedOf(-100)).toBe(-4)
    expect(speedOf(100)).toBe(4)
    expect(speedOf('快一点')).toBe(1)
  })

  /** 验证动画剪辑名去除空白、去重并过滤非字符串项。 */
  it('clip 名去重去空白', () => {
    const clips = normalizeModel({
      animations: { clips: [' spin ', 'spin', '', 7] },
    }).animations.clips
    expect(clips).toEqual(['spin'])
  })
})

/** 验证星空、底座与光柱特效配置的归一化规则。 */
describe('场景特效', () => {
  /** 验证三类场景特效默认关闭。 */
  it('三类都缺省关：不配特效就一个对象都不该建', () => {
    const effects = normalizeModel({}).sceneEffects
    expect(effects.starfield.enabled).toBe(false)
    expect(effects.pedestal.enabled).toBe(false)
    expect(effects.lightColumn.enabled).toBe(false)
  })

  /** 验证底座四项附属视觉开关默认开启。 */
  it('底座开了之后那四样缺省全在，不给一个空圆盘', () => {
    const pedestal = normalizeModel({
      sceneEffects: { pedestal: { enabled: true } },
    }).sceneEffects.pedestal
    expect(pedestal.ring).toBe(true)
    expect(pedestal.grid).toBe(true)
    expect(pedestal.gradientGround).toBe(true)
    expect(pedestal.contactShadow).toBe(true)
  })

  /** 验证底座附属开关支持逐项显式关闭。 */
  it('底座的四样能逐个关掉', () => {
    const pedestal = normalizeModel({
      sceneEffects: { pedestal: { enabled: true, ring: false } },
    }).sceneEffects.pedestal
    expect(pedestal.ring).toBe(false)
    expect(pedestal.grid).toBe(true)
  })

  /** 验证未知反射档、光柱模式与上升方式回落默认值。 */
  it('反射档与光柱模式不认识的取值回落到最省的那一档', () => {
    const effects = normalizeModel({
      sceneEffects: {
        pedestal: { reflection: 'raytrace' },
        lightColumn: { mode: 'laser', rise: 'pingpong' },
      },
    }).sceneEffects
    expect(effects.pedestal.reflection).toBe('none')
    expect(effects.lightColumn.mode).toBe('dome')
    expect(effects.lightColumn.rise).toBe('loop')
  })

  /** 验证特效强度与速度倍率夹取到合理区间。 */
  it('强度类倍率一律夹在 [0,2]', () => {
    const effects = normalizeModel({
      sceneEffects: {
        starfield: { density: 99, speed: -3 },
        lightColumn: { intensity: 99 },
      },
    }).sceneEffects
    expect(effects.starfield.density).toBe(2)
    expect(effects.starfield.speed).toBe(0)
    expect(effects.lightColumn.intensity).toBe(2)
  })

  /** 验证特效颜色仅识别十六进制或令牌，其余回落默认强调色。 */
  it('颜色只认 hex 与 token，别的回落到主题强调色', () => {
    const effects = normalizeModel({
      sceneEffects: {
        pedestal: { color: 'rebeccapurple' },
        lightColumn: { color: '--accent-primary' },
      },
    }).sceneEffects
    expect(effects.pedestal.color).toBe('#00d5ff')
    expect(effects.lightColumn.color).toBe('--accent-primary')
  })
})

/** 验证单个视点的归一化规则。 */
describe('视点', () => {
  /** 验证非对象视点条目会被丢弃。 */
  it('非对象条目丢掉', () => {
    expect(normalizeCamera('nope', 0)).toBeNull()
  })

  /** 验证缺失视点标识按输入下标稳定生成。 */
  it('缺 id 时按下标铸一个，同一份输入永远得到同一个', () => {
    expect(normalizeCamera({}, 2)?.id).toBe('camera-2')
  })

  /** 验证透视视野夹取到合法开区间并处理非法值。 */
  it('fov 夹进 three 认的开区间内', () => {
    expect(camera({ fov: 0 }).fov).toBe(MIN_CAMERA_FOV)
    expect(camera({ fov: 180 }).fov).toBe(MAX_CAMERA_FOV)
    expect(camera({ fov: 'wide' }).fov).toBe(DEFAULT_CAMERA_FOV)
  })

  /** 验证机位与注视点按分量容错为三维坐标。 */
  it('机位与注视点都是世界坐标，逐位容错', () => {
    const built = camera({ position: [1, 'x', 3], target: null })
    expect(built.position).toEqual([1, 0, 3])
    expect(built.target).toEqual([0, 0, 0])
  })
})

/** 验证默认机位挑选与退化视点过滤规则。 */
describe('默认机位', () => {
  /**
   * 构造机位与注视点分离的有效视点。
   * @param overrides 覆盖默认视点字段的配置片段
   */
  function usable(overrides: Record<string, unknown> = {}) {
    return camera({ position: [5, 5, 5], target: [0, 0, 0], ...overrides })
  }

  /** 验证存在默认标记时优先选择默认视点。 */
  it('标了默认就用它', () => {
    const cameras = [usable({ id: 'a' }), usable({ id: 'b', isDefault: true })]
    expect(defaultCameraOf(cameras)?.id).toBe('b')
  })

  /** 验证无默认标记时选择文档序首个可用视点。 */
  it('一个都没标时用文档序第一个', () => {
    const cameras = [usable({ id: 'a' }), usable({ id: 'b' })]
    expect(defaultCameraOf(cameras)?.id).toBe('a')
  })

  /** 验证多个默认标记时取最先出现的视点。 */
  it('多个都标了只认第一个', () => {
    const cameras = [
      usable({ id: 'a', isDefault: true }),
      usable({ id: 'b', isDefault: true }),
    ]
    expect(defaultCameraOf(cameras)?.id).toBe('a')
  })

  /** 验证视点列表为空时返回空值。 */
  it('一个视点都没有时给 null，不编一个出来', () => {
    expect(defaultCameraOf([])).toBeNull()
  })

  /** 验证机位与注视点重合的退化视点被跳过。 */
  it('机位与注视点重合时当没有默认视点，退回自动取景', () => {
    const cameras = [
      camera({ id: 'a', position: [0, 0, 0], target: [0, 0, 0] }),
    ]

    expect(defaultCameraOf(cameras)).toBeNull()
  })

  /** 验证仅包含退化视点时返回空值。 */
  it('只有退化视点时也给 null，不硬挑一个', () => {
    const cameras = [
      camera({ id: 'a', position: [1, 1, 1], target: [1, 1, 1] }),
      camera({ id: 'b', position: [2, 2, 2], target: [2, 2, 2] }),
    ]

    expect(defaultCameraOf(cameras)).toBeNull()
  })
})

/** 验证视点切换控件配置的归一化规则。 */
describe('视点切换控件', () => {
  /** 验证空输入返回默认关闭的按钮组配置。 */
  it('缺省不显示，形态是按钮组', () => {
    expect(normalizeViewpoints(undefined)).toEqual({
      enabled: false,
      mode: 'buttons',
      keyboard: false,
      dropdownWidth: null,
      menuWidth: null,
      items: [],
    })
  })

  /** 验证未知展示形态回落为按钮组。 */
  it('不认识的形态回落到按钮组', () => {
    expect(normalizeViewpoints({ mode: 'carousel' }).mode).toBe('buttons')
  })

  /** 验证顺序表去除空白与重复项。 */
  it('顺序表去重去空白；空表示按文档序全显示', () => {
    expect(normalizeViewpoints({ items: [' a ', 'a', ''] }).items).toEqual([
      'a',
    ])
  })

  /** 验证下拉框与菜单宽度夹取及非正数非法值回退。 */
  it('下拉选择框与菜单宽度按区间夹取，非法或非正数回退 null', () => {
    expect(
      normalizeViewpoints({ dropdownWidth: 168.4, menuWidth: 220 }),
    ).toMatchObject({ dropdownWidth: 168, menuWidth: 220 })
    expect(
      normalizeViewpoints({ dropdownWidth: 40, menuWidth: 999 }),
    ).toMatchObject({ dropdownWidth: 96, menuWidth: 560 })
    expect(
      normalizeViewpoints({ dropdownWidth: 0, menuWidth: 'wide' }),
    ).toMatchObject({ dropdownWidth: null, menuWidth: null })
  })
})
