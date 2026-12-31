/** @fileoverview 验证部件层的距离显隐、淡出、归属与包围盒、常态外观、状态染色、条件效果及重建恢复契约。 */
import { normalizeTwinConfig, type TwinPart } from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import type { DistanceContext } from '../src/distanceContext'
import { buildNodeIndex } from '../src/nodeIndex'
import { PartsLayer } from '../src/partsLayer'

/**
 * 判断三维对象是否为网格。
 * @param object 待判断的三维对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 构造相机位于 X 轴指定位置的距离上下文。
 * @param cameraX 相机 X 轴坐标
 */
function context(cameraX: number): DistanceContext {
  return {
    cameraPosition: new THREE.Vector3(cameraX, 0, 0),
    orbitTarget: new THREE.Vector3(0, 0, 0),
  }
}

/** 构造包含共用材质内外网格的测试模型夹具。 */
function model(): {
  root: THREE.Object3D
  inside: THREE.Mesh
  outside: THREE.Mesh
  shared: THREE.MeshStandardMaterial
} {
  const shared = new THREE.MeshStandardMaterial({ color: '#ff0000' })
  const root = new THREE.Group()
  const holder = new THREE.Group()
  holder.name = 'pump'
  const inside = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shared)
  holder.add(inside)
  const outside = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), shared)
  outside.name = 'other'
  root.add(holder, outside)
  root.updateMatrixWorld(true)
  return { root, inside, outside, shared }
}

/**
 * 构造归一化后的测试部件配置列表。
 * @param over 需要覆盖的部件配置项
 */
function parts(over: Record<string, unknown> = {}): readonly TwinPart[] {
  return normalizeTwinConfig({
    parts: [{ id: 'p1', name: '泵', nodes: ['pump'], ...over }],
  }).parts
}

/** 验证部件按距离规则显隐及未匹配节点容错。 */
describe('距离显隐', () => {
  /** 验证超出隐藏阈值时隐藏部件命中的对象。 */
  it('远于阈值时把部件命中的对象全部隐藏', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({ visibility: { hideAbove: { ref: 'orbit', value: 5 } } }),
    )

    layer.apply(context(50))

    expect(root.getObjectByName('pump')?.visible).toBe(false)
    layer.dispose()
  })

  /** 验证回到阈值范围内时重新显示部件对象。 */
  it('回到阈值内又显示出来', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({ visibility: { hideAbove: { ref: 'orbit', value: 5 } } }),
    )

    layer.apply(context(50))
    layer.apply(context(1))

    expect(root.getObjectByName('pump')?.visible).toBe(true)
    layer.dispose()
  })

  /** 验证未配置距离规则的部件保持显示。 */
  it('没配距离规则的部件不被碰', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts())

    layer.apply(context(9999))

    expect(root.getObjectByName('pump')?.visible).toBe(true)
    layer.dispose()
  })

  /** 验证未命中任何节点时应用距离规则不抛异常。 */
  it('部件一个节点都没命中时不出错', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts({ nodes: ['不存在'] }))

    expect(() => layer.apply(context(10))).not.toThrow()
    layer.dispose()
  })
})

/** 验证部件距离淡出的材质隔离与资源释放。 */
describe('淡出', () => {
  const FADED = {
    visibility: {
      fade: {
        at: { ref: 'orbit', value: 5 },
        direction: 'above',
        opacity: 0.25,
      },
    },
  }

  /** 验证淡出仅影响目标部件网格而不修改共享材质。 */
  it('只淡本部件的网格，共用同一份材质的别处不受影响', () => {
    const { root, inside, outside, shared } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(FADED))

    layer.apply(context(50))

    expect(inside.material).not.toBe(shared)
    expect(outside.material).toBe(shared)
    expect(shared.opacity).toBe(1)
    layer.dispose()
  })

  /** 验证淡出时按配置降低透明度并在返回阈值内恢复。 */
  it('淡出时按配的不透明度缩，回到阈值内恢复', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(FADED))

    layer.apply(context(50))
    const faded = inside.material
    expect(faded).toBeInstanceOf(THREE.Material)
    if (!(faded instanceof THREE.Material)) throw new Error('材质没被克隆')
    expect(faded.opacity).toBeCloseTo(0.25)

    layer.apply(context(1))
    expect(faded.opacity).toBeCloseTo(1)
    layer.dispose()
  })

  /** 验证未配置淡出的部件不克隆材质。 */
  it('没配淡出的部件不克隆材质，省下这份开销', () => {
    const { root, inside, shared } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts())

    expect(inside.material).toBe(shared)
    layer.dispose()
  })

  /** 验证释放部件层时销毁克隆出来的材质。 */
  it('释放时把克隆出来的材质一起 dispose', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(FADED))
    const clone = inside.material
    if (!(clone instanceof THREE.Material)) throw new Error('材质没被克隆')
    let disposed = false
    clone.addEventListener('dispose', () => {
      disposed = true
    })

    layer.dispose()

    expect(disposed).toBe(true)
  })
})

/** 验证部件归属查找、中心点与包围盒查询及重建清理。 */
describe('点击要用的归属与包围盒', () => {
  /** 验证可通过子网格沿父级链定位所属部件。 */
  it('从命中的子网格顺着父链找得到部件', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts())

    expect(layer.partAt(inside)?.id).toBe('p1')
    layer.dispose()
  })

  /** 验证非部件节点查询归属时返回空值。 */
  it('不属于任何部件的对象给 null', () => {
    const { root, outside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts())

    expect(layer.partAt(outside)).toBeNull()
    layer.dispose()
  })

  /** 验证可查询已匹配部件的中心点与非空包围盒。 */
  it('给得出部件的中心与包围盒', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts())

    expect(layer.centerOf('p1')).toBeInstanceOf(THREE.Vector3)
    expect(layer.boxOf('p1')?.isEmpty()).toBe(false)
    layer.dispose()
  })

  /** 验证未命中节点的部件中心与包围盒均返回空值。 */
  it('没命中任何节点的部件，中心与包围盒都是 null', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts({ nodes: ['不存在'] }))

    expect(layer.centerOf('p1')).toBeNull()
    expect(layer.boxOf('p1')).toBeNull()
    layer.dispose()
  })

  /** 验证重建后不再保留上一份配置中的部件索引。 */
  it('重建之后不再认得上一份配置里的部件', () => {
    const { root } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts())

    layer.build(buildNodeIndex(root), [])

    expect(layer.centerOf('p1')).toBeNull()
    layer.dispose()
  })
})

/** 验证部件常态透明度、淡出叠乘与常态染色应用。 */
describe('常态外观', () => {
  /** 验证配置透明度后克隆材质并按倍率缩放。 */
  it('配了透明度就克隆材质并按倍率缩', () => {
    const { root, inside, shared } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts({ look: { opacity: 0.3 } }))

    layer.apply(context(10))

    expect(inside.material).not.toBe(shared)
    if (!(inside.material instanceof THREE.Material)) {
      throw new Error('材质没被克隆')
    }
    expect(inside.material.opacity).toBeCloseTo(0.3)
    expect(shared.opacity).toBe(1)
    layer.dispose()
  })

  /** 验证距离淡出与配置透明度按乘法叠加。 */
  it('距离淡出乘在配置的透明度上，不是覆盖它', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({
        look: { opacity: 0.5 },
        visibility: {
          fade: {
            at: { ref: 'orbit', value: 5 },
            direction: 'above',
            opacity: 0.4,
          },
        },
      }),
    )

    layer.apply(context(50))

    if (!(inside.material instanceof THREE.Material)) {
      throw new Error('材质没被克隆')
    }
    expect(inside.material.opacity).toBeCloseTo(0.2)
    layer.dispose()
  })

  /** 验证配置常态色后按混合浓度染色。 */
  it('配了常态色就按浓度染上去', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({ look: { color: '#00ff00', blend: 1 } }),
    )

    layer.apply(context(10))

    if (!(inside.material instanceof THREE.MeshStandardMaterial)) {
      throw new Error('材质没被克隆')
    }
    expect(inside.material.color.getHexString()).toBe('00ff00')
    layer.dispose()
  })
})

/** 验证部件状态染色的档位匹配、渐变插值、隔离与异常回落。 */
describe('状态染色', () => {
  const TINTED = {
    look: { blend: 1 },
    tint: {
      stops: [
        { id: 'run', match: 'equals', equals: '1', color: '#00ff00' },
        { id: 'stop', match: 'equals', equals: '0', color: '#ff0000' },
      ],
      fallback: '#888888',
    },
  }

  /**
   * 读取网格克隆后的标准材质。
   * @param mesh 待读取的网格对象
   */
  function materialOf(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
    if (!(mesh.material instanceof THREE.MeshStandardMaterial)) {
      throw new Error('材质没被克隆')
    }
    return mesh.material
  }

  /** 验证实时读数切换时按命中的档位更新部件颜色。 */
  it('实时值命中哪一档就染哪个色', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(TINTED))

    layer.setValues({ p1: { value: 1 } })
    layer.apply(context(10))
    expect(materialOf(inside).color.getHexString()).toBe('00ff00')

    layer.setValues({ p1: { value: 0 } })
    layer.apply(context(10))
    expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    layer.dispose()
  })

  /** 验证实时读数缺失时回退至配置的回落色。 */
  it('取不到数时走回落色', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(TINTED))

    layer.setValues({ p1: { value: 1 } })
    layer.apply(context(10))
    layer.setValues({})
    layer.apply(context(10))

    expect(materialOf(inside).color.getHexString()).toBe('888888')
    layer.dispose()
  })

  /** 验证渐变染色按数值在区间内的位置插值计算颜色。 */
  it('渐变按值在区间里的位置插两端的色', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({
        look: { blend: 1 },
        tint: {
          mode: 'gradient',
          gradient: { min: 0, max: 100, from: '#000000', to: '#ffffff' },
        },
      }),
    )

    layer.setValues({ p1: { value: 100 } })
    layer.apply(context(10))

    expect(materialOf(inside).color.getHexString()).toBe('ffffff')
    layer.dispose()
  })

  /** 验证多个部件同帧执行渐变染色时彼此颜色互不干扰。 */
  it('两个部件同帧走渐变时互不串色', () => {
    const root = new THREE.Group()
    for (const name of ['a', 'b']) {
      const holder = new THREE.Group()
      holder.name = name
      holder.add(
        new THREE.Mesh(
          new THREE.BoxGeometry(1, 1, 1),
          new THREE.MeshStandardMaterial(),
        ),
      )
      root.add(holder)
    }
    root.updateMatrixWorld(true)
    const gradient = {
      mode: 'gradient',
      gradient: { min: 0, max: 100, from: '#000000', to: '#ffffff' },
    }
    const built = normalizeTwinConfig({
      parts: [
        { id: 'pa', nodes: ['a'], look: { blend: 1 }, tint: gradient },
        { id: 'pb', nodes: ['b'], look: { blend: 1 }, tint: gradient },
      ],
    }).parts
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), built)

    layer.setValues({ pa: { value: 0 }, pb: { value: 100 } })
    layer.apply(context(10))

    /**
     * 按父节点名称查找其下首个网格对象。
     * @param name 部件父节点名称
     */
    const meshOf = (name: string): THREE.Mesh => {
      const found: THREE.Object3D | undefined =
        root.getObjectByName(name)?.children[0]
      if (found === undefined || !isMesh(found)) throw new Error('找不到网格')
      return found
    }
    expect(materialOf(meshOf('a')).color.getHexString()).toBe('000000')
    expect(materialOf(meshOf('b')).color.getHexString()).toBe('ffffff')
    layer.dispose()
  })

  /** 验证无法解析宿主主题色 token 时保持部件原色。 */
  it('宿主取不到 token 时保持原色，不猜一个色', () => {
    const { root, inside } = model()
    const layer = new PartsLayer(null)
    layer.build(
      buildNodeIndex(root),
      parts({
        tint: { stops: [{ id: 'x', match: 'range', color: '--state-danger' }] },
      }),
    )

    layer.setValues({ p1: { value: 5 } })
    layer.apply(context(10))

    expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    layer.dispose()
  })

  /** 验证配置染色的部件在尚无读数时即完成材质克隆。 */
  it('配了染色的部件即使还没有值也克隆材质，值一到就染得上', () => {
    const { root, inside, shared } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(TINTED))

    expect(inside.material).not.toBe(shared)
    layer.dispose()
  })

  /** 验证染色读数处于 pending、error 或陈旧状态时回退至回落色。 */
  it('染色值处于 pending、error 或 isStale 时退回回落色，不残留过期命中色', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts(TINTED))

    layer.setValues({ p1: { value: 1, state: 'ok' } })
    layer.apply(context(10))
    expect(materialOf(inside).color.getHexString()).toBe('00ff00')

    for (const invalid of [
      { value: 1, state: 'pending' as const },
      { value: 1, state: 'error' as const },
      { value: 1, state: 'ok' as const, isStale: true },
    ]) {
      layer.setValues({ p1: invalid })
      layer.apply(context(10))
      expect(materialOf(inside).color.getHexString()).toBe('888888')
    }

    layer.setValues({ p1: { value: 1, state: 'ok' } })
    layer.apply(context(10))
    expect(materialOf(inside).color.getHexString()).toBe('00ff00')
    layer.dispose()
  })
})

/** 验证部件条件效果的闪烁、呼吸、相位、优先级与异常输入防护。 */
describe('条件效果', () => {
  const EFFECT = {
    mode: 'point',
    operator: 'eq',
    threshold: 1,
    pattern: 'blink',
    color: '#00ff00',
    blend: 1,
    glow: 2,
    periodMs: 1000,
  }

  /**
   * 读取网格克隆后的标准材质。
   * @param mesh 待读取的网格对象
   */
  function materialOf(mesh: THREE.Mesh): THREE.MeshStandardMaterial {
    if (!(mesh.material instanceof THREE.MeshStandardMaterial)) {
      throw new Error('缺少标准材质')
    }
    return mesh.material
  }

  /** 验证条件开启时闪烁并在关闭或无值时恢复实时染色。 */
  it('开关量开启时闪烁，条件关闭或无值时恢复实时染色', () => {
    const { root, inside, outside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({
        look: { blend: 1 },
        tint: { stops: [{ equals: '7', color: '#0000ff' }] },
        effect: EFFECT,
      }),
    )
    layer.setValues({ p1: { value: 7 } })
    layer.setEffectValues({ p1: { value: true } })
    layer.applyAppearance()
    const material = materialOf(inside)

    expect(material.color.getHexString()).toBe('00ff00')
    expect(materialOf(outside).color.getHexString()).toBe('ff0000')
    layer.update(0.5)
    expect(material.color.getHexString()).toBe('0000ff')
    layer.update(0.5)
    expect(material.color.getHexString()).toBe('00ff00')

    layer.setEffectValues({ p1: { value: false } })
    layer.update(0)
    expect(material.color.getHexString()).toBe('0000ff')
    layer.setEffectValues({ p1: { value: 1 } })
    layer.update(0)
    expect(material.color.getHexString()).toBe('00ff00')
    layer.setEffectValues({})
    layer.update(0)
    expect(material.color.getHexString()).toBe('0000ff')
    layer.dispose()
  })

  /** 验证连续开启读数维持闪烁相位且重新触发时从高亮相位开始。 */
  it('连续开启读数不重置闪烁相位，重新触发从亮相位开始', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts({ effect: EFFECT }))
    layer.setEffectValues({ p1: { value: 1 } })
    layer.applyAppearance()
    layer.update(0.5)

    layer.setEffectValues({ p1: { value: '1' } })
    layer.update(0)

    expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    layer.setEffectValues({ p1: { value: 0 } })
    layer.update(0)
    layer.setEffectValues({ p1: { value: 1 } })
    layer.update(0)
    expect(materialOf(inside).color.getHexString()).toBe('00ff00')
    layer.dispose()
  })

  /** 验证持续效果保留距离淡出且帧更新不改变隐藏对象可见性。 */
  it('持续效果保留距离淡出，更新帧不打开隐藏对象', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({
        effect: { ...EFFECT, mode: 'always', pattern: 'steady' },
        look: { opacity: 0.5 },
        visibility: {
          fade: {
            at: { ref: 'orbit', value: 5 },
            direction: 'above',
            opacity: 0.4,
          },
        },
      }),
    )
    layer.apply(context(50))
    const holder = root.getObjectByName('pump')
    if (holder === undefined) throw new Error('找不到部件')
    holder.visible = false

    layer.update(0.5)

    expect(root.getObjectByName('pump')?.visible).toBe(false)
    expect(materialOf(inside).opacity).toBeCloseTo(0.2)
    expect(materialOf(inside).color.getHexString()).toBe('00ff00')
    layer.applyAppearance()
    layer.update(0.5)
    expect(materialOf(inside).opacity).toBeCloseTo(0.5)
    expect(root.getObjectByName('pump')?.visible).toBe(false)
    layer.dispose()
  })

  /** 验证效果未激活时仍克隆材质并在重建释放后恢复原所有权。 */
  it('效果未开启也先克隆材质，重建后恢复原始所有权', () => {
    const { root, inside, shared } = model()
    const layer = new PartsLayer()
    const config = parts({ effect: EFFECT })
    layer.build(buildNodeIndex(root), config)
    expect(inside.material).not.toBe(shared)
    layer.setEffectValues({ p1: { value: 1 } })
    layer.applyAppearance()

    layer.build(buildNodeIndex(root), config)
    layer.setEffectValues({})
    layer.applyAppearance()

    expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    layer.dispose()
    expect(inside.material).toBe(shared)
  })

  /** 验证呼吸效果按半周期与全周期平滑恢复和高亮。 */
  it('呼吸效果半周期恢复常态，全周期重新高亮', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({ effect: { ...EFFECT, mode: 'always', pattern: 'pulse' } }),
    )
    layer.applyAppearance()
    layer.update(0.25)

    expect(materialOf(inside).color.r).toBeCloseTo(0.5)
    expect(materialOf(inside).color.g).toBeCloseTo(0.5)
    layer.update(0.25)
    expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    layer.update(0.5)
    expect(materialOf(inside).color.getHexString()).toBe('00ff00')
    layer.dispose()
  })

  /** 验证禁用的效果不改变常态材质。 */
  it('关闭效果保留常态材质，更新时不触发高亮', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(
      buildNodeIndex(root),
      parts({ effect: { ...EFFECT, enabled: false, mode: 'always' } }),
    )

    layer.applyAppearance()
    layer.update(0.25)

    expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    expect(materialOf(inside).emissive.getHexString()).toBe('000000')
    layer.dispose()
  })

  /** 验证重叠部件以后建配置优先且先建效果不抢占材质所有权。 */
  it('后建部件的材质优先，先建部件的闪烁不抢所有权', () => {
    const { root, inside, shared } = model()
    const layer = new PartsLayer()
    const config = normalizeTwinConfig({
      parts: [
        { id: 'first', nodes: ['pump'], effect: { ...EFFECT, mode: 'always' } },
        {
          id: 'last',
          nodes: ['pump'],
          look: { color: '#0000ff', blend: 1, opacity: 0.5 },
        },
      ],
    }).parts
    layer.build(buildNodeIndex(root), config)
    layer.applyAppearance()
    const material = inside.material

    layer.update(0.5)
    layer.update(0.5)

    expect(inside.material).toBe(material)
    expect(materialOf(inside).color.getHexString()).toBe('0000ff')
    expect(materialOf(inside).opacity).toBe(0.5)
    layer.build(buildNodeIndex(root), [])
    expect(inside.material).toBe(shared)
    layer.dispose()
  })

  /** 验证效果主题色从宿主解析并保持原材质隔离。 */
  it('效果主题色从宿主解析，透明度和材质原件保持隔离', () => {
    const { root, inside, shared } = model()
    const host = document.createElement('div')
    host.style.setProperty('--state-warning', '#00ff00')
    document.body.append(host)
    const layer = new PartsLayer(host)
    layer.build(
      buildNodeIndex(root),
      parts({
        effect: { ...EFFECT, mode: 'always', color: '--state-warning' },
      }),
    )

    layer.applyAppearance()

    expect(materialOf(inside).color.getHexString()).toBe('00ff00')
    expect(shared.color.getHexString()).toBe('ff0000')
    expect(shared.opacity).toBe(1)
    layer.dispose()
    host.remove()
  })

  /** 验证效果输入处于 pending、error 或陈旧状态时不触发高亮。 */
  it('效果输入处于 pending、error 或 isStale 时不触发高亮', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts({ effect: EFFECT }))

    for (const invalid of [
      { value: 1, state: 'pending' as const },
      { value: 1, state: 'error' as const },
      { value: 1, state: 'ok' as const, isStale: true },
    ]) {
      layer.setEffectValues({ p1: invalid })
      layer.applyAppearance()
      expect(materialOf(inside).color.getHexString()).toBe('ff0000')
    }
    layer.dispose()
  })
})

/** 验证部件层反复重建与释放时的资源和基线还原契约。 */
describe('重建', () => {
  /** 验证重叠透明部件仅由末尾部件持有排序并在重建时完整还原资源。 */
  it('重叠透明部件只让最后一个部件持有排序，重建时还原所有资源', () => {
    const { root, inside, shared } = model()
    const geometry = inside.geometry
    const beforeRender = vi.fn()
    inside.onBeforeRender = beforeRender
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'first',
          nodes: ['pump'],
          look: { opacity: 0.5 },
          visibility: {
            fade: {
              at: { ref: 'orbit', value: 20 },
              direction: 'above',
              opacity: 0.25,
            },
          },
        },
        { id: 'last', nodes: ['pump'], look: { opacity: 0.75 } },
      ],
    }).parts
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), config)
    layer.apply(context(10))
    const sorted = inside.geometry
    let disposed = 0
    sorted.addEventListener('dispose', () => {
      disposed += 1
    })

    layer.apply(context(50))

    expect(inside.geometry).toBe(sorted)
    layer.build(buildNodeIndex(root), [])
    expect(inside.geometry).toBe(geometry)
    expect(inside.material).toBe(shared)
    expect(inside.onBeforeRender === beforeRender).toBe(true)
    expect(disposed).toBe(1)
    layer.dispose()
  })

  /** 验证反复重建不导致部件透明度累积漂移。 */
  it('反复重建不让透明度一路往下漂', () => {
    const { root, inside } = model()
    const layer = new PartsLayer()
    const config = parts({ look: { opacity: 0.5 } })

    for (let round = 0; round < 3; round += 1) {
      layer.build(buildNodeIndex(root), config)
      layer.applyAppearance()
    }

    if (!(inside.material instanceof THREE.Material)) {
      throw new Error('材质没被克隆')
    }
    expect(inside.material.opacity).toBeCloseTo(0.5)
    layer.dispose()
  })

  /** 验证释放部件层后网格恢复原始材质引用。 */
  it('释放之后网格拿回它自己那份材质', () => {
    const { root, inside, shared } = model()
    const layer = new PartsLayer()
    layer.build(buildNodeIndex(root), parts({ look: { opacity: 0.5 } }))

    layer.dispose()

    expect(inside.material).toBe(shared)
  })
})
