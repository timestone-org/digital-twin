/** @fileoverview 场景特效层的对象按需构建、资源回收、尺寸缩放、动画更新与取色兜底测试。 */
import type {
  TwinLightColumn,
  TwinPedestal,
  TwinSceneEffects,
  TwinStarfield,
} from '@dt/twin-config'
import * as THREE from 'three'
import { Reflector } from 'three/addons/objects/Reflector.js'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SceneEffectsLayer } from '../src/sceneEffects'

/** 场景特效中可渲染对象联合类型。 */
type Renderable = THREE.Mesh | THREE.Points | THREE.Line

/**
 * 构造星空特效测试配置。
 * @param overrides 需要覆盖的星空配置字段
 */
function starfield(overrides: Partial<TwinStarfield> = {}): TwinStarfield {
  return { enabled: false, density: 1, speed: 1, nebula: false, ...overrides }
}

/**
 * 构造底座特效测试配置。
 * @param overrides 需要覆盖的底座配置字段
 */
function pedestal(overrides: Partial<TwinPedestal> = {}): TwinPedestal {
  return {
    enabled: false,
    color: '#00ff88',
    ring: true,
    grid: true,
    gradientGround: true,
    contactShadow: true,
    reflection: 'none',
    radius: 1.6,
    ...overrides,
  }
}

/**
 * 构造光柱特效测试配置。
 * @param overrides 需要覆盖的光柱配置字段
 */
function lightColumn(
  overrides: Partial<TwinLightColumn> = {},
): TwinLightColumn {
  return {
    enabled: false,
    mode: 'beam',
    color: '#00ff88',
    intensity: 1,
    speed: 1,
    height: 1.15,
    rise: 'loop',
    ...overrides,
  }
}

/**
 * 构造默认全关的场景特效测试配置。
 * @param overrides 需要覆盖的特效配置字段
 */
function effects(overrides: Partial<TwinSceneEffects> = {}): TwinSceneEffects {
  return {
    starfield: starfield(),
    pedestal: pedestal(),
    lightColumn: lightColumn(),
    ...overrides,
  }
}

/** 构造全部三类特效均启用的测试配置。 */
function allOn(): TwinSceneEffects {
  return {
    starfield: starfield({ enabled: true, nebula: true }),
    pedestal: pedestal({ enabled: true }),
    lightColumn: lightColumn({ enabled: true, mode: 'dome' }),
  }
}

/**
 * 判断对象是否为可渲染对象。
 * @param object 待检查的三维对象
 */
function isRenderable(object: THREE.Object3D): object is Renderable {
  return (
    object instanceof THREE.Mesh ||
    object instanceof THREE.Points ||
    object instanceof THREE.Line
  )
}

/**
 * 收集特效层对象树中的全部节点。
 * @param layer 目标场景特效层
 */
function objectsOf(layer: SceneEffectsLayer): THREE.Object3D[] {
  const found: THREE.Object3D[] = []
  layer.group.traverse((object: THREE.Object3D) => {
    found.push(object)
  })
  return found
}

/**
 * 过滤返回特效层中的全部可渲染对象。
 * @param layer 目标场景特效层
 */
function renderablesOf(layer: SceneEffectsLayer): Renderable[] {
  return objectsOf(layer).filter(isRenderable)
}

/**
 * 返回特效层中所有可渲染对象的名称列表。
 * @param layer 目标场景特效层
 */
function namesOf(layer: SceneEffectsLayer): string[] {
  return renderablesOf(layer).map((object) => object.name)
}

/**
 * 按名称查找特效层中的可渲染对象，缺失时抛错。
 * @param layer 目标场景特效层
 * @param name 目标对象名称
 */
function partOf(layer: SceneEffectsLayer, name: string): Renderable {
  const found = renderablesOf(layer).find((object) => object.name === name)
  if (found === undefined) throw new Error(`这份输入本该建出 ${name}`)
  return found
}

/**
 * 获取底座反射对象实例。
 * @param layer 目标场景特效层
 */
function reflectionOf(layer: SceneEffectsLayer): Reflector {
  const reflection = partOf(layer, 'twin-pedestal-reflection')
  if (!(reflection instanceof Reflector)) {
    throw new Error('底座反射本该由 Reflector 渲染')
  }
  return reflection
}

/**
 * 提取可渲染对象上的全部材质列表。
 * @param object 目标可渲染对象
 */
function materialsOf(object: Renderable): THREE.Material[] {
  return Array.isArray(object.material) ? object.material : [object.material]
}

/**
 * 读取底座着色器材质的十六进制颜色值。
 * @param object 目标可渲染对象
 */
function surfaceColorOf(object: Renderable): string {
  const material = materialsOf(object)[0]
  const color: unknown =
    material instanceof THREE.ShaderMaterial
      ? material.uniforms['uColor']?.value
      : null
  if (!(color instanceof THREE.Color)) throw new Error('底座表面缺少颜色')
  return color.getHexString()
}

/**
 * 读取着色器材质中的指定数值型 uniform。
 * @param object 目标可渲染对象
 * @param name 目标 uniform 名称
 */
function uniformNumber(object: Renderable, name: string): number {
  const material = materialsOf(object)[0]
  if (!(material instanceof THREE.ShaderMaterial)) {
    throw new Error('这一件本该是着色器材质')
  }
  const uniform = material.uniforms[name]
  if (uniform === undefined) throw new Error(`没有 ${name} 这个 uniform`)
  const value: unknown = uniform.value
  if (typeof value !== 'number') throw new Error(`${name} 不是数值`)
  return value
}

/**
 * 返回几何体位置属性中的顶点数量。
 * @param object 目标可渲染对象
 */
function vertexCount(object: Renderable): number {
  return object.geometry.getAttribute('position').count
}

/**
 * 汇总特效层内所有节点的位置、缩放与旋转分量。
 * @param layer 目标场景特效层
 */
function transformNumbers(layer: SceneEffectsLayer): number[] {
  return objectsOf(layer).flatMap((object) => [
    object.position.x,
    object.position.y,
    object.position.z,
    object.scale.x,
    object.scale.y,
    object.scale.z,
    object.rotation.x,
    object.rotation.y,
    object.rotation.z,
  ])
}

let hosts: HTMLElement[] = []

/**
 * 创建并挂载设置了指定样式变量的宿主元素。
 * @param token CSS 自定义属性名
 * @param value CSS 自定义属性值
 */
function hostWith(token: string, value: string): HTMLElement {
  const element = document.createElement('div')
  element.style.setProperty(token, value)
  document.body.append(element)
  hosts.push(element)
  return element
}

afterEach(() => {
  for (const host of hosts) host.remove()
  hosts = []
})

/** 验证未启用的特效类别不会创建场景对象。 */
describe('关掉的特效不建对象', () => {
  /** 验证全部特效关闭时对象组为空。 */
  it('三个都关时组里一个对象都没有', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects())

    expect(layer.group.children).toHaveLength(0)
    expect(renderablesOf(layer)).toHaveLength(0)
  })

  /** 验证仅开启星空时仅创建星空对象。 */
  it('只开星空时只有星空的对象', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ starfield: starfield({ enabled: true }) }))

    expect(namesOf(layer)).toEqual(['twin-starfield-points'])
  })

  /** 验证仅开启底座时仅创建底座各组成部分。 */
  it('只开底座时只有底座的四片', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ pedestal: pedestal({ enabled: true }) }))

    expect([...namesOf(layer)].sort()).toEqual([
      'twin-pedestal-grid',
      'twin-pedestal-ground',
      'twin-pedestal-ring',
      'twin-pedestal-shadow',
    ])
  })

  /** 验证仅开启光柱时仅创建光柱对象。 */
  it('只开光柱时只有光柱的对象', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ lightColumn: lightColumn({ enabled: true }) }))

    expect(namesOf(layer)).toEqual(['twin-light-beam'])
  })

  /** 验证三类特效同时开启时全部对象均被创建。 */
  it('三个都开时三类都在', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())

    expect(namesOf(layer)).toHaveLength(7)
  })
})

/** 验证星空星云开关、密度缩放、确定性分布与旋转速度。 */
describe('星空', () => {
  /** 验证关闭星云开关时不创建辉光对象。 */
  it('nebula 关时不建辉光层', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ starfield: starfield({ enabled: true, nebula: false }) }),
    )

    expect(namesOf(layer)).not.toContain('twin-starfield-nebula')
  })

  /** 验证开启星云开关时创建辉光对象。 */
  it('nebula 开时多一层辉光', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ starfield: starfield({ enabled: true, nebula: true }) }),
    )

    expect(namesOf(layer)).toContain('twin-starfield-nebula')
  })

  /** 验证星点顶点数量随密度参数增减。 */
  it('点数随 density 缩放', () => {
    const dense = new SceneEffectsLayer()
    dense.build(
      effects({ starfield: starfield({ enabled: true, density: 2 }) }),
    )
    const sparse = new SceneEffectsLayer()
    sparse.build(
      effects({ starfield: starfield({ enabled: true, density: 0.5 }) }),
    )

    expect(vertexCount(partOf(dense, 'twin-starfield-points'))).toBeGreaterThan(
      vertexCount(partOf(sparse, 'twin-starfield-points')),
    )
  })

  /** 验证密度为零时跳过星点对象但保留星云对象。 */
  it('density 为 0 时不建星点，星云照建', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({
        starfield: starfield({ enabled: true, density: 0, nebula: true }),
      }),
    )

    expect(namesOf(layer)).toEqual(['twin-starfield-nebula'])
  })

  /** 验证相同配置多次构建得到一致的星点坐标。 */
  it('同一份配置两次建出同一片星空', () => {
    const first = new SceneEffectsLayer()
    first.build(effects({ starfield: starfield({ enabled: true }) }))
    const second = new SceneEffectsLayer()
    second.build(effects({ starfield: starfield({ enabled: true }) }))
    /**
     * 读取特效层星点位置缓冲数组。
     * @param layer 目标场景特效层
     */
    const toArray = (layer: SceneEffectsLayer): number[] =>
      Array.from(
        partOf(layer, 'twin-starfield-points').geometry.getAttribute('position')
          .array,
      )

    expect(toArray(first)).toEqual(toArray(second))
  })

  /** 验证速度为正时星空随帧更新持续旋转。 */
  it('星空每帧自转', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ starfield: starfield({ enabled: true, speed: 1 }) }))
    layer.update(1)
    const spun = partOf(layer, 'twin-starfield-points').parent?.rotation.y ?? 0

    expect(spun).toBeGreaterThan(0)
  })

  /** 验证速度为零时星空保持静止。 */
  it('speed 为 0 时不转', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ starfield: starfield({ enabled: true, speed: 0 }) }))
    layer.update(1)
    const spun = partOf(layer, 'twin-starfield-points').parent?.rotation.y ?? 1

    expect(spun).toBe(0)
  })
})

/** 验证底座四个子开关独立控制及垂直分层防重叠。 */
describe('底座的四个开关各自单独关', () => {
  const PARTS: readonly {
    label: string
    name: string
    off: Partial<TwinPedestal>
  }[] = [
    { label: '光圈', name: 'twin-pedestal-ring', off: { ring: false } },
    { label: '网格', name: 'twin-pedestal-grid', off: { grid: false } },
    {
      label: '渐变地',
      name: 'twin-pedestal-ground',
      off: { gradientGround: false },
    },
    {
      label: '接触阴影',
      name: 'twin-pedestal-shadow',
      off: { contactShadow: false },
    },
  ]

  for (const part of PARTS) {
    /** 验证单独关闭某个底座子组件时仅省略该对象。 */
    it(`关掉${part.label}时不建它的对象，其余三片照建`, () => {
      const layer = new SceneEffectsLayer()
      layer.build(
        effects({ pedestal: pedestal({ enabled: true, ...part.off }) }),
      )

      expect(namesOf(layer)).not.toContain(part.name)
      expect(namesOf(layer)).toHaveLength(3)
    })
  }

  /** 验证四个子开关全部关闭时不创建底座对象。 */
  it('四个全关时底座一个对象都不建', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({
        pedestal: pedestal({
          enabled: true,
          ring: false,
          grid: false,
          gradientGround: false,
          contactShadow: false,
        }),
      }),
    )

    expect(renderablesOf(layer)).toHaveLength(0)
  })

  /** 验证底座四层组件处于不同高度避免共面闪烁。 */
  it('四片各自抬开一点，不共面', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ pedestal: pedestal({ enabled: true }) }))
    layer.setWorldScale(10)
    const heights = renderablesOf(layer).map((object) => object.position.y)

    expect(new Set(heights).size).toBe(4)
  })
})

/** 验证底座反射模式差异及重建时的离屏目标释放。 */
describe('底座反射', () => {
  /** 验证关闭反射时不创建反射对象。 */
  it('不反射时不建额外渲染对象', () => {
    const layer = new SceneEffectsLayer()

    layer.build(
      effects({
        pedestal: pedestal({ enabled: true, reflection: 'none' }),
      }),
    )

    expect(namesOf(layer)).not.toContain('twin-pedestal-reflection')
  })

  /** 验证镜面反射较柔和反射具有更高分辨率与透明度及更低模糊度。 */
  it('柔和与镜面都建真实反射，镜面更清晰也更强', () => {
    const soft = new SceneEffectsLayer()
    soft.build(
      effects({
        pedestal: pedestal({ enabled: true, reflection: 'soft' }),
      }),
    )
    const mirror = new SceneEffectsLayer()
    mirror.build(
      effects({
        pedestal: pedestal({ enabled: true, reflection: 'mirror' }),
      }),
    )
    const softReflection = reflectionOf(soft)
    const mirrorReflection = reflectionOf(mirror)

    expect(mirrorReflection.getRenderTarget().width).toBeGreaterThan(
      softReflection.getRenderTarget().width,
    )
    expect(uniformNumber(mirrorReflection, 'uOpacity')).toBeGreaterThan(
      uniformNumber(softReflection, 'uOpacity'),
    )
    expect(uniformNumber(softReflection, 'uBlur')).toBeGreaterThan(
      uniformNumber(mirrorReflection, 'uBlur'),
    )
  })

  /** 验证重建特效时销毁不再使用的反射离屏渲染目标。 */
  it('重建时销毁反射的离屏渲染目标', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({
        pedestal: pedestal({ enabled: true, reflection: 'mirror' }),
      }),
    )
    const reflection = reflectionOf(layer)
    const dispose = vi.spyOn(reflection.getRenderTarget(), 'dispose')

    layer.build(effects())

    expect(dispose).toHaveBeenCalledOnce()
  })
})

/** 验证光柱模式几何、位置偏移、不透明度与扫描进度更新。 */
describe('光柱', () => {
  /** 验证 beam 模式创建光柱对象。 */
  it('beam 画细光柱', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, mode: 'beam' }) }),
    )

    expect(namesOf(layer)).toEqual(['twin-light-beam'])
  })

  /** 验证 dome 模式创建半球罩对象。 */
  it('dome 画包裹的半球罩', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, mode: 'dome' }) }),
    )

    expect(namesOf(layer)).toEqual(['twin-light-dome'])
  })

  /** 验证光柱抬高半高以贴地而半球罩保持基准高度。 */
  it('细光柱抬起半个高度站在地面上，半球罩不抬', () => {
    const beam = new SceneEffectsLayer()
    beam.build(
      effects({ lightColumn: lightColumn({ enabled: true, mode: 'beam' }) }),
    )
    beam.setWorldScale(10)
    const mesh = partOf(beam, 'twin-light-beam')
    const dome = new SceneEffectsLayer()
    dome.build(
      effects({ lightColumn: lightColumn({ enabled: true, mode: 'dome' }) }),
    )
    dome.setWorldScale(10)

    expect(mesh.position.y).toBeCloseTo(mesh.scale.y / 2)
    expect(partOf(dome, 'twin-light-dome').position.y).toBe(0)
  })

  /** 验证光柱不透明度随强度增大而提高。 */
  it('intensity 越大越不透明', () => {
    const strong = new SceneEffectsLayer()
    strong.build(
      effects({ lightColumn: lightColumn({ enabled: true, intensity: 2 }) }),
    )
    const weak = new SceneEffectsLayer()
    weak.build(
      effects({ lightColumn: lightColumn({ enabled: true, intensity: 0.4 }) }),
    )

    expect(
      uniformNumber(partOf(strong, 'twin-light-beam'), 'uOpacity'),
    ).toBeGreaterThan(
      uniformNumber(partOf(weak, 'twin-light-beam'), 'uOpacity'),
    )
  })

  /** 验证光柱不透明度上限为 1。 */
  it('不透明度封顶在 1', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, intensity: 2 }) }),
    )

    expect(
      uniformNumber(partOf(layer, 'twin-light-beam'), 'uOpacity'),
    ).toBeLessThanOrEqual(1)
  })

  /** 验证帧更新推进光柱扫描进度。 */
  it('扫描随帧推进', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ lightColumn: lightColumn({ enabled: true }) }))
    layer.update(1)

    expect(
      uniformNumber(partOf(layer, 'twin-light-beam'), 'uProgress'),
    ).toBeGreaterThan(0)
  })

  /** 验证速度为零时扫描进度保持不变。 */
  it('speed 为 0 时扫描不动', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, speed: 0 }) }),
    )
    layer.update(10)

    expect(uniformNumber(partOf(layer, 'twin-light-beam'), 'uProgress')).toBe(0)
  })

  /** 验证循环模式下扫描进度到达终点后回绕。 */
  it('loop 走到头会绕回来', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, rise: 'loop' }) }),
    )
    for (let frame = 0; frame < 40; frame += 1) layer.update(0.5)
    const progress = uniformNumber(
      partOf(layer, 'twin-light-beam'),
      'uProgress',
    )

    expect(progress).toBeGreaterThanOrEqual(0)
    expect(progress).toBeLessThan(1)
  })

  /** 验证单次模式下扫描进度到达终点后保持为 1。 */
  it('once 只走一趟，停在终点', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, rise: 'once' }) }),
    )
    for (let frame = 0; frame < 40; frame += 1) layer.update(0.5)

    expect(uniformNumber(partOf(layer, 'twin-light-beam'), 'uProgress')).toBe(1)
  })
})

/** 验证基准原点定位在重建特效后保持稳定。 */
describe('基准原点', () => {
  /** 验证设置基准原点时整体平移特效层组。 */
  it('整层挪到基准原点上，三类特效同一个中心', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())

    layer.setOrigin([12, 3, -8])

    expect(layer.group.position.toArray()).toEqual([12, 3, -8])
  })

  /** 验证重建特效内容后保留既有基准原点位置。 */
  it('重建特效不会把基准原点丢回世界原点', () => {
    const layer = new SceneEffectsLayer()
    layer.setOrigin([12, 3, -8])

    layer.build(allOn())

    expect(layer.group.position.toArray()).toEqual([12, 3, -8])
  })
})

/** 验证特效资源复用、主题色刷新、重建清理与彻底销毁。 */
describe('释放', () => {
  /** 验证无关配置变更时复用反射目标并延续扫描进度。 */
  it('编辑无关配置后复用反射目标并连续播放扫描动画', () => {
    const layer = new SceneEffectsLayer()
    const config = effects({
      pedestal: pedestal({ enabled: true, reflection: 'soft' }),
      lightColumn: lightColumn({ enabled: true }),
    })
    layer.build(config)
    layer.update(0.8)
    const scan = partOf(layer, 'twin-light-beam')
    const progress = uniformNumber(scan, 'uProgress')
    const reflection = reflectionOf(layer).getRenderTarget()
    const dispose = vi.spyOn(reflection, 'dispose')

    layer.build(structuredClone(config))

    expect(reflectionOf(layer).getRenderTarget()).toBe(reflection)
    expect(dispose).not.toHaveBeenCalled()
    expect(uniformNumber(partOf(layer, 'twin-light-beam'), 'uProgress')).toBe(
      progress,
    )
    layer.dispose()
    expect(dispose).toHaveBeenCalledOnce()
  })

  /** 验证宿主主题变量变化后重新构建会应用最新颜色。 */
  it('相同特效配置在宿主主题色变化后重新取色', () => {
    const host = hostWith('--stage-tone', '#00ff88')
    const config = effects({
      pedestal: pedestal({ enabled: true, color: '--stage-tone' }),
    })
    const layer = new SceneEffectsLayer()
    layer.build(config, host)
    host.style.setProperty('--stage-tone', '#ff0033')
    layer.build(config, host)
    expect(surfaceColorOf(partOf(layer, 'twin-pedestal-ring'))).toBe('ff0033')
    layer.dispose()
  })

  /** 验证释放特效层时销毁全部几何与材质资源。 */
  it('每一份几何与材质都 dispose 掉', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    const parts = renderablesOf(layer)
    const spies = parts.flatMap((object) => [
      vi.spyOn(object.geometry, 'dispose'),
      ...materialsOf(object).map((material) => vi.spyOn(material, 'dispose')),
    ])

    layer.dispose()

    expect(spies).not.toHaveLength(0)
    for (const spy of spies) expect(spy).toHaveBeenCalled()
  })

  /** 验证释放特效层后对象组内无残留子节点。 */
  it('清完之后组里什么都不剩', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    layer.dispose()

    expect(layer.group.children).toHaveLength(0)
    expect(renderablesOf(layer)).toHaveLength(0)
  })

  /** 验证重建特效前释放并移除旧对象避免叠加。 */
  it('重建先清旧的，不叠加', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ starfield: starfield({ enabled: true }) }))
    const stars = partOf(layer, 'twin-starfield-points')
    const spy = vi.spyOn(stars.geometry, 'dispose')

    layer.build(effects({ pedestal: pedestal({ enabled: true }) }))

    expect(spy).toHaveBeenCalled()
    expect(namesOf(layer)).not.toContain('twin-starfield-points')
    expect(renderablesOf(layer)).toHaveLength(4)
  })

  /** 验证释放后继续调用帧更新不会重新创建对象。 */
  it('清完之后再 update 也没有任何事发生', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    layer.dispose()
    layer.update(0.5)

    expect(layer.group.children).toHaveLength(0)
  })
})

/** 验证特效尺寸随模型体量、半径与高度倍率缩放及异常值兜底。 */
describe('随模型体量缩放', () => {
  /** 验证底座尺寸随世界体量增大而放大。 */
  it('大模型上底座跟着变大', () => {
    const layer = new SceneEffectsLayer()
    layer.build(effects({ pedestal: pedestal({ enabled: true }) }))
    layer.setWorldScale(100)
    const big = partOf(layer, 'twin-pedestal-ring').scale.x
    layer.setWorldScale(1)
    const small = partOf(layer, 'twin-pedestal-ring').scale.x

    expect(big).toBeGreaterThan(small)
  })

  /** 验证构建前设置的世界体量在构建后立即生效。 */
  it('build 之前设的体量在 build 时就生效', () => {
    const layer = new SceneEffectsLayer()
    layer.setWorldScale(100)
    layer.build(effects({ pedestal: pedestal({ enabled: true }) }))

    expect(partOf(layer, 'twin-pedestal-ring').scale.x).toBeGreaterThan(1)
  })

  /** 验证底座缩放随 radius 倍率增大而增大。 */
  it('radius 倍数越大底座越大', () => {
    const wide = new SceneEffectsLayer()
    wide.build(effects({ pedestal: pedestal({ enabled: true, radius: 4 }) }))
    wide.setWorldScale(10)
    const narrow = new SceneEffectsLayer()
    narrow.build(
      effects({ pedestal: pedestal({ enabled: true, radius: 0.5 }) }),
    )
    narrow.setWorldScale(10)

    expect(partOf(wide, 'twin-pedestal-ring').scale.x).toBeGreaterThan(
      partOf(narrow, 'twin-pedestal-ring').scale.x,
    )
  })

  /** 验证超大体量模型重建底座时 radius 倍率仍生效。 */
  it('毫米级大模型重建底座时 radius 仍然能改变尺寸', () => {
    const layer = new SceneEffectsLayer()
    layer.setWorldScale(10_000)
    layer.build(effects({ pedestal: pedestal({ enabled: true, radius: 0.5 }) }))
    const narrow = partOf(layer, 'twin-pedestal-ring').scale.x

    layer.build(effects({ pedestal: pedestal({ enabled: true, radius: 8 }) }))
    const wide = partOf(layer, 'twin-pedestal-ring').scale.x

    expect(wide).toBeGreaterThan(narrow)
  })

  /** 验证光柱高度随 height 倍率增大而升高。 */
  it('height 倍数越大光柱越高', () => {
    const tall = new SceneEffectsLayer()
    tall.build(
      effects({ lightColumn: lightColumn({ enabled: true, height: 4 }) }),
    )
    tall.setWorldScale(10)
    const low = new SceneEffectsLayer()
    low.build(
      effects({ lightColumn: lightColumn({ enabled: true, height: 0.2 }) }),
    )
    low.setWorldScale(10)

    expect(partOf(tall, 'twin-light-beam').scale.y).toBeGreaterThan(
      partOf(low, 'twin-light-beam').scale.y,
    )
  })

  /** 验证超大体量模型上光柱高度倍率仍生效。 */
  it('毫米级大模型上 height 倍数照样生效', () => {
    /**
     * 计算指定高度倍率下的光柱缩放高度。
     * @param height 光柱高度倍率
     */
    const heightAt = (height: number): number => {
      const layer = new SceneEffectsLayer()
      layer.build(
        effects({ lightColumn: lightColumn({ enabled: true, height }) }),
      )
      layer.setWorldScale(4000)
      return partOf(layer, 'twin-light-beam').scale.y
    }

    expect(heightAt(2)).toBeGreaterThan(heightAt(1))
  })

  /** 验证超大体量模型上半球罩占地半径与底座采用同一上限。 */
  it('毫米级大模型上半球罩的占地与底座同一个封顶', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ lightColumn: lightColumn({ enabled: true, mode: 'dome' }) }),
    )
    layer.setWorldScale(4000)

    expect(partOf(layer, 'twin-light-dome').scale.x).toBeLessThanOrEqual(
      400 * 1.05,
    )
  })

  for (const diagonal of [Number.NaN, 0, -12, Number.POSITIVE_INFINITY]) {
    /** 验证无效世界对角线回退为基线值且不产出非有限变换。 */
    it(`对角线是 ${String(diagonal)} 时按 1 算，不产出 NaN 尺寸`, () => {
      const layer = new SceneEffectsLayer()
      layer.build(allOn())
      layer.setWorldScale(diagonal)

      for (const value of transformNumbers(layer)) {
        expect(Number.isFinite(value)).toBe(true)
      }
      expect(partOf(layer, 'twin-pedestal-ring').scale.x).toBeGreaterThan(0)
    })
  }

  /** 验证极小世界体量下底座与半球罩尺寸仍大于零。 */
  it('体量小到极点也不缩成 0', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    layer.setWorldScale(0.0001)

    expect(partOf(layer, 'twin-pedestal-ring').scale.x).toBeGreaterThan(0)
    expect(partOf(layer, 'twin-light-dome').scale.y).toBeGreaterThan(0)
  })

  /** 验证极大世界体量下全部节点变换值保持有限。 */
  it('体量大到极点也有封顶', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    layer.setWorldScale(1e9)

    for (const value of transformNumbers(layer)) {
      expect(Number.isFinite(value)).toBe(true)
    }
  })
})

/** 验证异常或零值帧间隔下动画与变换保持数值稳定。 */
describe('帧间隔的兜底', () => {
  for (const delta of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    /** 验证非法帧间隔不会污染节点变换或动画进度。 */
    it(`update(${String(delta)}) 不把 NaN 写进任何 transform`, () => {
      const layer = new SceneEffectsLayer()
      layer.build(allOn())
      layer.setWorldScale(8)
      layer.update(0.016)
      layer.update(delta)

      for (const value of transformNumbers(layer)) {
        expect(Number.isFinite(value)).toBe(true)
      }
      expect(
        Number.isFinite(
          uniformNumber(partOf(layer, 'twin-light-dome'), 'uProgress'),
        ),
      ).toBe(true)
    })
  }

  /** 验证负帧间隔不会回退已有扫描进度。 */
  it('倒退的帧间隔不把动画拉回去', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    layer.update(1)
    const before = uniformNumber(partOf(layer, 'twin-light-dome'), 'uProgress')
    layer.update(-5)

    expect(uniformNumber(partOf(layer, 'twin-light-dome'), 'uProgress')).toBe(
      before,
    )
  })

  /** 验证零帧间隔不推进扫描进度。 */
  it('0 帧间隔什么都不动', () => {
    const layer = new SceneEffectsLayer()
    layer.build(allOn())
    layer.update(0)

    expect(uniformNumber(partOf(layer, 'twin-light-dome'), 'uProgress')).toBe(0)
  })
})

/** 验证特效颜色的 hex 解析、宿主变量读取与无效值兜底。 */
describe('取色', () => {
  /** 验证十六进制色值直接应用到特效材质。 */
  it('hex 色规格直接用', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ pedestal: pedestal({ enabled: true, color: '#123456' }) }),
    )

    expect(surfaceColorOf(partOf(layer, 'twin-pedestal-ring'))).toBe('123456')
  })

  /** 验证样式变量从宿主元素级联样式中读取。 */
  it('token 从宿主的级联里取', () => {
    const host = hostWith('--stage-tone', '#00ff88')
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ pedestal: pedestal({ enabled: true, color: '--stage-tone' }) }),
      host,
    )

    expect(surfaceColorOf(partOf(layer, 'twin-pedestal-ring'))).toBe('00ff88')
  })

  /** 验证无法解析的颜色规格回退到默认兜底色且不中断构建。 */
  it('色规格取不到时用兜底色', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({
        pedestal: pedestal({ enabled: true, color: 'rebeccapurple' }),
        lightColumn: lightColumn({ enabled: true, color: 'rebeccapurple' }),
      }),
    )

    expect(surfaceColorOf(partOf(layer, 'twin-pedestal-ring'))).toBe('00cefc')
    expect(namesOf(layer)).toContain('twin-light-beam')
  })

  /** 验证缺失宿主元素时样式变量回退到默认兜底色。 */
  it('没有宿主时 token 取不出，同样退到兜底色', () => {
    const layer = new SceneEffectsLayer()
    layer.build(
      effects({ pedestal: pedestal({ enabled: true, color: '--stage-tone' }) }),
    )

    expect(surfaceColorOf(partOf(layer, 'twin-pedestal-ring'))).toBe('00cefc')
  })
})
