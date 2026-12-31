/**
 * @fileoverview 验证能量流层的构建清理、资源释放、数值安全、方向控制、帧间隔限制、缩放与配色契约。
 */
import type { TwinAnchor, TwinFlowLink, Vec3 } from '@dt/twin-config'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { FlowLayer } from '../src/flowLayer'

// 默认常显的可见性配置
const ALWAYS_SHOWN = {
  visible: true,
  hideBelow: null,
  hideAbove: null,
  fade: null,
}

/**
 * 构造测试用能量流连线配置。
 * @param overrides 需要覆盖的连线字段
 */
function flow(overrides: Partial<TwinFlowLink> = {}): TwinFlowLink {
  return {
    id: 'f1',
    name: '冷却水',
    kind: 'water',
    pathAnchors: ['a1', 'a2'],
    width: 1,
    reversible: false,
    visibility: ALWAYS_SHOWN,
    ...overrides,
  }
}

/**
 * 构造测试用锚点对象。
 * @param id 锚点标识
 * @param position 三维空间坐标
 */
function anchor(id: string, position: Vec3): TwinAnchor {
  return {
    id,
    name: id,
    position,
    label: '',
    unit: '',
    decimals: null,
    visibility: ALWAYS_SHOWN,
  }
}

const LINE: TwinAnchor[] = [anchor('a1', [0, 0, 0]), anchor('a2', [10, 0, 0])] // 默认直线测试路径

/**
 * 判断三维对象是否为网格实例。
 * @param object 待判断的三维对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 收集能量流层中的所有网格对象。
 * @param layer 目标能量流层
 */
function meshesOf(layer: FlowLayer): THREE.Mesh[] {
  const found: THREE.Object3D[] = []
  layer.group.traverse((object: THREE.Object3D) => {
    found.push(object)
  })
  return found.filter(isMesh)
}

/**
 * 筛选能量流层中的管线网格。
 * @param layer 目标能量流层
 */
function tubesOf(layer: FlowLayer): THREE.Mesh[] {
  return meshesOf(layer).filter(
    (mesh) => mesh.geometry instanceof THREE.TubeGeometry,
  )
}

/**
 * 筛选能量流层中的粒子网格。
 * @param layer 目标能量流层
 */
function particlesOf(layer: FlowLayer): THREE.Mesh[] {
  return meshesOf(layer).filter(
    (mesh) => mesh.geometry instanceof THREE.SphereGeometry,
  )
}

/**
 * 获取能量流层中的首根管线网格。
 * @param layer 目标能量流层
 */
function firstTube(layer: FlowLayer): THREE.Mesh {
  const tube = tubesOf(layer)[0]
  if (tube === undefined) throw new Error('这份输入本该建出管线')
  return tube
}

/**
 * 获取能量流层中的首个粒子网格。
 * @param layer 目标能量流层
 */
function firstParticle(layer: FlowLayer): THREE.Mesh {
  const particle = particlesOf(layer)[0]
  if (particle === undefined) throw new Error('这份输入本该建出粒子')
  return particle
}

/**
 * 提取网格使用的基础材质并校验类型。
 * @param mesh 目标网格对象
 */
function materialOf(mesh: THREE.Mesh): THREE.MeshBasicMaterial {
  const material = mesh.material
  if (Array.isArray(material) || !(material instanceof THREE.MeshBasicMaterial))
    throw new Error('这一层每条流只用一份 MeshBasicMaterial')
  return material
}

/**
 * 展开能量流层中所有粒子的三维坐标。
 * @param layer 目标能量流层
 */
function particleCoords(layer: FlowLayer): number[] {
  return particlesOf(layer).flatMap((mesh) => [
    mesh.position.x,
    mesh.position.y,
    mesh.position.z,
  ])
}

/**
 * 读取网格几何的顶点位置数组。
 * @param mesh 目标网格对象
 */
function vertexCoords(mesh: THREE.Mesh): number[] {
  return Array.from(mesh.geometry.getAttribute('position').array)
}

/**
 * 检测数值列表中是否存在非法数值。
 * @param values 待检查的数值序列
 */
function hasNaN(values: readonly number[]): boolean {
  return values.some((value) => Number.isNaN(value))
}

let hosts: HTMLElement[] = []

/**
 * 创建带指定 CSS 自定义变量的宿主元素并登记清理。
 * @param token CSS 变量名
 * @param value CSS 变量取值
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

/** 验证能量流层的构建、过滤、重合点处理与重建行为。 */
describe('建与清', () => {
  /** 验证单条能量流构建出一根管线与多个粒子。 */
  it('一条流建一根管线加一串粒子', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)

    expect(tubesOf(layer)).toHaveLength(1)
    expect(particlesOf(layer).length).toBeGreaterThan(1)
  })

  /** 验证有效路径点不足两个时不构建任何网格。 */
  it('可解析的点不足两个就不建对象', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ pathAnchors: ['a1'] })], LINE)

    expect(meshesOf(layer)).toHaveLength(0)
  })

  /** 验证跳过悬空锚点后使用剩余有效点构建无异常管线。 */
  it('悬空的锚点引用只跳过那个点，剩下的点仍然成线', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ pathAnchors: ['a1', 'ghost', 'a2'] })], LINE)

    expect(tubesOf(layer)).toHaveLength(1)
    expect(hasNaN(vertexCoords(firstTube(layer)))).toBe(false)
  })

  /** 验证全部锚点均悬空时不构建任何网格。 */
  it('全是悬空引用时一个对象都不建', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ pathAnchors: ['ghost1', 'ghost2'] })], LINE)

    expect(meshesOf(layer)).toHaveLength(0)
  })

  /** 验证连续重合点合并后不足两点时不构建网格。 */
  it('连着的重合点并成一个点，并不了两点就不建', () => {
    const layer = new FlowLayer(null)
    const same: TwinAnchor[] = [
      anchor('a1', [1, 2, 3]),
      anchor('a2', [1, 2, 3]),
    ]
    layer.build([flow()], same)

    expect(meshesOf(layer)).toHaveLength(0)
  })

  /** 验证合并重合点后的路径不会生成非法顶点坐标。 */
  it('重合点被并掉后剩下的路径不出 NaN 顶点', () => {
    const layer = new FlowLayer(null)
    const path: TwinAnchor[] = [
      anchor('a1', [0, 0, 0]),
      anchor('a2', [0, 0, 0]),
      anchor('a3', [10, 0, 0]),
    ]
    layer.build([flow({ pathAnchors: ['a1', 'a2', 'a3'] })], path)

    expect(hasNaN(vertexCoords(firstTube(layer)))).toBe(false)
  })

  /** 验证不可见的能量流不构建任何网格。 */
  it('看不见的流一个对象都不建', () => {
    const layer = new FlowLayer(null)
    layer.build(
      [
        flow({
          visibility: {
            visible: false,
            hideBelow: null,
            hideAbove: null,
            fade: null,
          },
        }),
      ],
      LINE,
    )

    expect(meshesOf(layer)).toHaveLength(0)
  })

  /** 验证重建时先清空已有流对象而不重复叠加。 */
  it('重建先清旧的，不叠加', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ id: 'f1' }), flow({ id: 'f2' })], LINE)
    layer.build([flow({ id: 'f3' })], LINE)

    expect(tubesOf(layer)).toHaveLength(1)
  })

  /** 验证多条能量流共享同一份粒子几何资源。 */
  it('粒子几何全场共用，不是一条流一份', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ id: 'f1' }), flow({ id: 'f2' })], LINE)
    const geometries = new Set(particlesOf(layer).map((mesh) => mesh.geometry))

    expect(geometries.size).toBe(1)
  })

  /** 验证粒子在构建完成时已位于有效路径起点。 */
  it('粒子建完就在路径上，不等第一帧', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)

    expect(hasNaN(particleCoords(layer))).toBe(false)
    expect(firstParticle(layer).position.x).toBeCloseTo(0)
  })
})

/** 验证能量流层销毁、重建与缩放时的资源释放契约。 */
describe('释放', () => {
  /** 验证销毁时释放管线、粒子几何与对应材质资源。 */
  it('管线几何、粒子几何与两份材质都 dispose 掉', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    const tube = firstTube(layer)
    const particle = firstParticle(layer)
    const spies = [
      vi.spyOn(tube.geometry, 'dispose'),
      vi.spyOn(particle.geometry, 'dispose'),
      vi.spyOn(materialOf(tube), 'dispose'),
      vi.spyOn(materialOf(particle), 'dispose'),
    ]

    layer.dispose()

    for (const spy of spies) expect(spy).toHaveBeenCalled()
  })

  /** 验证销毁后清空层根节点下的全部子对象。 */
  it('清完之后组里什么都不剩', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.dispose()

    expect(layer.group.children).toHaveLength(0)
  })

  /** 验证重建时释放被替换的旧管线几何。 */
  it('重建时旧的管线几何也 dispose 掉', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    const spy = vi.spyOn(firstTube(layer).geometry, 'dispose')

    layer.build([flow()], LINE)

    expect(spy).toHaveBeenCalled()
  })

  /** 验证修改体量时释放被替换的旧管线几何。 */
  it('改体量时被换掉的管线几何也 dispose 掉', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    const spy = vi.spyOn(firstTube(layer).geometry, 'dispose')

    layer.setWorldScale(50)

    expect(spy).toHaveBeenCalled()
  })
})

/** 验证流动强度、激活状态、异常绑定与陈旧态表现。 */
describe('强度与激活', () => {
  /** 验证正强度推动粒子沿路径前进。 */
  it('正强度让粒子往前走', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeGreaterThan(0)
  })

  /** 验证更高强度产生更快的粒子推进距离。 */
  it('强度大的走得更远', () => {
    const fast = new FlowLayer(null)
    fast.build([flow()], LINE)
    fast.setValues({ f1: { intensity: 1, active: true } })
    fast.update(0.1)
    const slow = new FlowLayer(null)
    slow.build([flow()], LINE)
    slow.setValues({ f1: { intensity: 0.2, active: true } })
    slow.update(0.1)

    expect(firstParticle(fast).position.x).toBeGreaterThan(
      firstParticle(slow).position.x,
    )
  })

  /** 验证数字字符串形式的强度可正常驱动流动。 */
  it('数字字符串的强度也认', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: '1', active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeGreaterThan(0)
  })

  /** 验证缺失对应值时粒子保持静止且坐标合法。 */
  it('取不到这条流的值时静止', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ other: { intensity: 1, active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
    expect(hasNaN(particleCoords(layer))).toBe(false)
  })

  /** 验证非数值强度下保持静止且不产生非法坐标。 */
  it('强度是 NaN 时静止，位置里也没有 NaN', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: Number.NaN, active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
    expect(hasNaN(particleCoords(layer))).toBe(false)
  })

  /** 验证不可解析的文本强度下保持静止。 */
  it('强度是一段读不出数的文本时静止', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: '未知', active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
  })

  /** 验证未激活状态停止流动并切换为灰显低透明外观。 */
  it('active 为假时静止且灰显', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: false } })
    layer.update(0.1)
    const material = materialOf(firstParticle(layer))

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
    expect(material.color.getHexString()).toBe('6b7686')
    expect(material.opacity).toBeLessThan(0.2)
  })

  /** 验证激活值为零时按停流处理。 */
  it('active 为 0 同样当停流', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: 0 } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
  })

  /** 验证激活值为字符串 false 时按停流处理。 */
  it("active 是字符串 'false' 时当停流", () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: 'false' } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
  })

  /** 验证激活值为非空有效文本时按流动处理。 */
  it('active 是非空文本时当在流', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: 'on' } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeGreaterThan(0)
  })

  /** 验证未绑定激活态时仅凭强度即可正常流动。 */
  it('只绑了强度没绑激活时照常流动', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: undefined } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeGreaterThan(0)
    expect(materialOf(firstParticle(layer)).color.getHexString()).not.toBe(
      '6b7686',
    )
  })

  /** 验证从停流恢复激活后粒子颜色还原。 */
  it('停流之后再恢复，颜色跟着回来', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: false } })
    layer.setValues({ f1: { intensity: 1, active: true } })

    expect(materialOf(firstParticle(layer)).color.getHexString()).toBe('4cc9ff')
  })

  /** 验证绑定处于待定或错误状态时静止并灰显。 */
  it('绑定处于 pending 或 error 时静止且灰显，不推进粒子', () => {
    for (const state of ['pending', 'error'] as const) {
      const layer = new FlowLayer(null)
      layer.build([flow()], LINE)
      layer.setValues({ f1: { intensity: 1, active: true, state } })
      layer.update(0.1)

      expect(firstParticle(layer).position.x).toBeCloseTo(0)
      expect(materialOf(firstParticle(layer)).color.getHexString()).toBe(
        '6b7686',
      )
      expect(materialOf(firstParticle(layer)).opacity).toBeLessThan(0.2)
    }
  })

  /** 验证陈旧态暂停推进并降亮标记，数据恢复新鲜后还原流动与外观。 */
  it('陈旧态停止流动推进并降亮标 stale，恢复新鲜后恢复颜色、亮度与流速', () => {
    const layer = new FlowLayer(hostWith('--state-offline', '#8a9aa6'))
    layer.build([flow()], LINE)
    layer.setValues({
      f1: { intensity: 1, active: true, state: 'ok', isStale: true },
    })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
    expect(firstTube(layer).userData.stale).toBe(true)
    expect(materialOf(firstParticle(layer)).opacity).toBeLessThan(0.6)
    expect(materialOf(firstParticle(layer)).opacity).toBeGreaterThan(0.2)
    expect(materialOf(firstParticle(layer)).color.getHexString()).not.toBe(
      '4cc9ff',
    )

    layer.setValues({ f1: { intensity: 1, active: true, state: 'ok' } })
    layer.update(0.1)
    expect(firstTube(layer).userData.stale).toBe(false)
    expect(firstParticle(layer).position.x).toBeGreaterThan(0)
    expect(materialOf(firstParticle(layer)).color.getHexString()).toBe('4cc9ff')
    expect(materialOf(firstParticle(layer)).opacity).toBeCloseTo(0.95)
  })
})

/** 验证负强度在不同可逆配置下的方向语义。 */
describe('方向', () => {
  /** 验证不可逆流在负强度下保持静止。 */
  it('reversible 为假时负强度不反向也不正向', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ reversible: false })], LINE)
    layer.setValues({ f1: { intensity: -1, active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
  })

  /** 验证可逆流在负强度下反向回绕流动。 */
  it('reversible 为真时负强度往回流', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ reversible: true })], LINE)
    layer.setValues({ f1: { intensity: -1, active: true } })
    layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeGreaterThan(9)
    expect(hasNaN(particleCoords(layer))).toBe(false)
  })
})

/** 验证帧间隔异常值的防护与相位回绕行为。 */
describe('帧间隔', () => {
  /** 验证非法帧间隔不推进粒子且不产生非法坐标。 */
  it('deltaSeconds 是 NaN 时不推进，也不写出 NaN 坐标', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: true } })
    layer.update(Number.NaN)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
    expect(hasNaN(particleCoords(layer))).toBe(false)
  })

  /** 验证负帧间隔不引起反向推进。 */
  it('deltaSeconds 为负时不倒着走', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: true } })
    layer.update(-1)

    expect(firstParticle(layer).position.x).toBeCloseTo(0)
    expect(hasNaN(particleCoords(layer))).toBe(false)
  })

  /** 验证超长帧间隔会被截断至安全上限。 */
  it('超长的一帧按上限截断', () => {
    const capped = new FlowLayer(null)
    capped.build([flow()], LINE)
    capped.setValues({ f1: { intensity: 1, active: true } })
    capped.update(30)
    const stepped = new FlowLayer(null)
    stepped.build([flow()], LINE)
    stepped.setValues({ f1: { intensity: 1, active: true } })
    stepped.update(0.1)

    expect(firstParticle(capped).position.x).toBeCloseTo(
      firstParticle(stepped).position.x,
    )
  })

  /** 验证相位循环回绕后粒子仍约束在有效路径范围内。 */
  it('相位绕满一圈之后仍留在路径上', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: true } })
    layer.setWorldScale(1000)
    for (let tick = 0; tick < 50; tick += 1) layer.update(0.1)

    expect(firstParticle(layer).position.x).toBeGreaterThanOrEqual(0)
    expect(firstParticle(layer).position.x).toBeLessThanOrEqual(10)
  })
})

/** 验证往返路径的几何健壮性。 */
describe('往返与回环', () => {
  /** 验证往返路径可生成有效且全部有限的管线顶点。 */
  it('往返的流建得出管线，顶点里没有 NaN', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ pathAnchors: ['a1', 'a2', 'a1'] })], LINE)
    layer.setWorldScale(10)

    const positions = firstTube(layer).geometry.getAttribute('position')
    expect(positions.count).toBeGreaterThan(0)
    for (let index = 0; index < positions.array.length; index += 1) {
      expect(Number.isFinite(positions.array[index])).toBe(true)
    }
  })
})

/** 验证管线尺寸与流速随模型体量及线宽缩放的契约。 */
describe('随模型体量缩放', () => {
  /** 验证较大体量下粒子与管线尺寸相应放大。 */
  it('大模型上管线与粒子都更粗', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setWorldScale(100)
    const big = firstParticle(layer).scale.x
    layer.setWorldScale(1)
    const small = firstParticle(layer).scale.x

    expect(big).toBeGreaterThan(small)
  })

  /** 验证较大体量下粒子推进速度相应提高。 */
  it('体量大的模型上流速也跟着快', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setValues({ f1: { intensity: 1, active: true } })
    layer.update(0.1)
    const slow = firstParticle(layer).position.x
    layer.setWorldScale(100)
    layer.update(0.1)
    const advanced = firstParticle(layer).position.x - slow

    expect(advanced).toBeGreaterThan(slow)
  })

  /** 验证体量未变化时复用已有管线几何实例。 */
  it('体量没变时不重建管线几何', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setWorldScale(10)
    const geometry = firstTube(layer).geometry

    layer.setWorldScale(10)
    expect(firstTube(layer).geometry).toBe(geometry)

    layer.setWorldScale(20)
    expect(firstTube(layer).geometry).not.toBe(geometry)
  })

  /** 验证线宽因子越大对应粒子与管线越粗。 */
  it('线宽因子大的流管线更粗', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ id: 'f1', width: 4 })], LINE)
    const wide = firstParticle(layer).scale.x
    layer.build([flow({ id: 'f1', width: 1 })], LINE)

    expect(wide).toBeGreaterThan(firstParticle(layer).scale.x)
  })

  /** 验证非法对角线体量回退默认值而不产生非法尺寸。 */
  it('对角线取不到时按 1 算，不产出 NaN 尺寸', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setWorldScale(Number.NaN)

    expect(Number.isNaN(firstParticle(layer).scale.x)).toBe(false)
    expect(hasNaN(vertexCoords(firstTube(layer)))).toBe(false)
  })

  /** 验证零对角线体量回退至有效默认缩放。 */
  it('对角线是 0 时同样按 1 算', () => {
    const layer = new FlowLayer(null)
    layer.build([flow()], LINE)
    layer.setWorldScale(0)

    expect(firstParticle(layer).scale.x).toBeGreaterThan(0)
  })
})

/** 验证能量流种类与主题变量配色解析规则。 */
describe('种类配色', () => {
  /** 验证已知种类使用对应的内置配色。 */
  it('认得的种类用内置色', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ kind: 'electricity' })], LINE)

    expect(materialOf(firstParticle(layer)).color.getHexString()).toBe('ffd166')
  })

  /** 验证空种类名称回退至缺省配色。 */
  it('空的种类用缺省色', () => {
    const layer = new FlowLayer(null)
    layer.build([flow({ kind: '' })], LINE)

    expect(materialOf(firstParticle(layer)).color.getHexString()).toBe('00cefc')
  })

  /** 验证主题定义了对应变量时优先采用主题配色。 */
  it('主题里配了这一种类的 token 时以主题为准', () => {
    const host = hostWith('--flow-water', '#123456')
    const layer = new FlowLayer(host)
    layer.build([flow({ kind: 'Water' })], LINE)

    expect(materialOf(firstParticle(layer)).color.getHexString()).toBe('123456')
  })

  /** 验证非合法变量格式的种类名称直接回退至缺省配色。 */
  it('种类名不是 token 形状时不去拼变量名，直接用缺省色', () => {
    const host = hostWith('--flow-water', '#123456')
    const layer = new FlowLayer(host)
    layer.build([flow({ kind: '冷却 水' })], LINE)

    expect(materialOf(firstParticle(layer)).color.getHexString()).toBe('00cefc')
  })
})
