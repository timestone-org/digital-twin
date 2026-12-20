/** @fileoverview 箭头层的对象构建、资源与 DOM 释放、朝向计算、读数展示与体量缩放契约。 */
import type { TwinArrow } from '@dt/twin-config'
import * as THREE from 'three'
import { describe, expect, it, vi } from 'vitest'

import { ArrowLayer } from '../src/arrowLayer'

/**
 * 构造测试用箭头配置对象。
 * @param overrides 需要覆盖的箭头属性
 */
function arrow(overrides: Partial<TwinArrow> = {}): TwinArrow {
  return {
    id: 'a1',
    name: '进气',
    position: [0, 0, 0],
    direction: [0, 1, 0],
    length: 1,
    width: 1,
    labelText: '',
    prefix: '',
    unit: 'm/s',
    decimals: 1,
    color: '#00ff00',
    visibility: { visible: true, hideBelow: null, hideAbove: null, fade: null },
    ...overrides,
  }
}

/**
 * 提取箭头层中全部标签节点的文本内容。
 * @param layer 箭头层实例
 */
function labelTexts(layer: ArrowLayer): string[] {
  return layer.group.children
    .filter((child) => child.type === 'Object3D' && 'element' in child)
    .map((child) => {
      const element = (child as unknown as { element: HTMLElement }).element
      return element.textContent ?? ''
    })
}

/**
 * 判断场景对象是否为网格。
 * @param object 待判断的三维对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/**
 * 收集箭头层中的全部网格对象。
 * @param layer 箭头层实例
 */
function meshesOf(layer: ArrowLayer): THREE.Mesh[] {
  const found: THREE.Object3D[] = []
  layer.group.traverse((object: THREE.Object3D) => {
    found.push(object)
  })
  return found.filter(isMesh)
}

/**
 * 获取箭头层中的首个网格对象，缺失时抛错。
 * @param layer 箭头层实例
 */
function firstMesh(layer: ArrowLayer): THREE.Mesh {
  const mesh = meshesOf(layer)[0]
  if (mesh === undefined) throw new Error('这份输入本该建出网格')
  return mesh
}

/** 验证箭头对象的构建、显隐过滤、重建清理与几何复用。 */
describe('建与清', () => {
  /** 验证单支可见箭头会创建杆与锥头两个网格。 */
  it('一支箭头建一根杆加一个锥头', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow()])

    expect(meshesOf(layer)).toHaveLength(2)
  })

  /** 验证不可见箭头不会创建任何网格对象。 */
  it('看不见的箭头一个对象都不建', () => {
    const layer = new ArrowLayer(null)
    layer.build([
      arrow({
        visibility: {
          visible: false,
          hideBelow: null,
          hideAbove: null,
          fade: null,
        },
      }),
    ])

    expect(meshesOf(layer)).toHaveLength(0)
  })

  /** 验证重建箭头层时会先清理旧对象。 */
  it('重建先清旧的，不叠加', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ id: 'a1' }), arrow({ id: 'a2' })])
    layer.build([arrow({ id: 'a3' })])

    expect(meshesOf(layer)).toHaveLength(2)
  })

  /** 验证多支箭头共享杆与锥头几何体。 */
  it('两份几何全场共用，不是一支箭头一份', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ id: 'a1' }), arrow({ id: 'a2' })])
    const geometries = new Set(meshesOf(layer).map((mesh) => mesh.geometry))

    expect(geometries.size).toBe(2)
  })
})

/** 验证箭头层销毁时的资源与 DOM 清理。 */
describe('释放', () => {
  /** 验证销毁时释放全部几何与材质资源。 */
  it('几何与材质都 dispose 掉', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow()])
    const mesh = firstMesh(layer)
    const material = mesh.material
    if (Array.isArray(material)) throw new Error('箭头只用一份材质')
    const geometrySpy = vi.spyOn(mesh.geometry, 'dispose')
    const materialSpy = vi.spyOn(material, 'dispose')

    layer.dispose()

    expect(geometrySpy).toHaveBeenCalled()
    expect(materialSpy).toHaveBeenCalled()
  })

  /** 验证销毁时从文档中移除标签 DOM 节点。 */
  it('标签的 DOM 从页面上摘掉', () => {
    const host = document.createElement('div')
    document.body.append(host)
    const layer = new ArrowLayer(null)
    layer.build([arrow({ labelText: '进气' })])
    const element = layer.group.children.find(
      (child) => 'element' in child,
    ) as unknown as { element: HTMLElement }
    host.append(element.element)

    layer.dispose()

    expect(element.element.isConnected).toBe(false)
    host.remove()
  })

  /** 验证销毁后箭头层组内无残留子对象。 */
  it('清完之后组里什么都不剩', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow()])
    layer.dispose()

    expect(layer.group.children).toHaveLength(0)
  })
})

/** 验证箭头朝向旋转计算的正确性与数值稳定性。 */
describe('朝向', () => {
  /** 验证朝向正 Y 轴时保持零旋转。 */
  it('朝 +Y 时不旋转', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ direction: [0, 1, 0] })])
    const pivot = layer.group.children[0]

    expect(pivot?.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0)
  })

  /** 验证朝向负 Y 轴时能给出确定的翻转方向。 */
  it('朝 -Y 这个退化角度上也给出确定的翻转', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ direction: [0, -1, 0] })])
    const pivot = layer.group.children[0]
    const tip = new THREE.Vector3(0, 1, 0).applyQuaternion(
      pivot?.quaternion ?? new THREE.Quaternion(),
    )

    expect(tip.y).toBeCloseTo(-1)
    expect(Number.isNaN(tip.x)).toBe(false)
  })

  /** 验证非轴向或横向矢量能正确对准方向。 */
  it('斜向也能对上', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ direction: [1, 0, 0] })])
    const pivot = layer.group.children[0]
    const tip = new THREE.Vector3(0, 1, 0).applyQuaternion(
      pivot?.quaternion ?? new THREE.Quaternion(),
    )

    expect(tip.x).toBeCloseTo(1)
  })
})

/** 验证箭头标签文案、实时读数、缺测与陈旧态展示。 */
describe('读数', () => {
  /** 验证无读数时仅展示固定标签文案。 */
  it('没有值时显示固定文案', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ labelText: '进气' })])

    expect(labelTexts(layer)).toEqual(['进气'])
  })

  /** 验证存在读数时按格式拼接固定文案、数值与单位。 */
  it('固定文案与读数拼在一起', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ labelText: '进气' })])
    layer.setValues({ a1: { value: 3.14 } })

    expect(labelTexts(layer)).toEqual(['进气 3.1 m/s'])
  })

  /** 验证文案与读数均为空时显示缺测占位符。 */
  it('两样都空时说取不到，不留一块空白', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ labelText: '', unit: '' })])

    expect(labelTexts(layer)).toEqual(['—'])
  })

  /** 验证非有限数值不会被渲染到标签上。 */
  it('非有限数不上屏', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ labelText: '进气' })])
    layer.setValues({ a1: { value: Number.NaN } })

    expect(labelTexts(layer)).toEqual(['进气 m/s'])
  })

  /** 验证已绑定箭头在 pending、error 或空读数时显示占位符而不回退静态文案。 */
  it('已绑定但 pending 或 error 或空读数时显示缺测占位符，绝不回退静态文案', () => {
    const layer = new ArrowLayer(null)
    layer.build([
      arrow({ id: 'a-pending', labelText: '进气 12.5' }),
      arrow({ id: 'a-error', labelText: '排风 9.0' }),
      arrow({ id: 'a-empty', labelText: '回风 6.0' }),
      arrow({ id: 'a-unbound', labelText: '静态风向' }),
    ])
    layer.setValues({
      'a-pending': { value: undefined, state: 'pending' },
      'a-error': { value: 99, state: 'error' },
      'a-empty': { value: null, state: 'ok' },
    })

    expect(labelTexts(layer)).toEqual(['—', '—', '—', '静态风向'])
    const labels = layer.group.children
      .filter((child) => child.type === 'Object3D' && 'element' in child)
      .map((child) => (child as unknown as { element: HTMLElement }).element)
    expect(labels[0]?.dataset.slotState).toBe('pending')
    expect(labels[1]?.dataset.slotState).toBe('error')
    expect(labels[2]?.dataset.slotState).toBeUndefined()
    expect(labels[3]?.dataset.slotState).toBeUndefined()
  })

  /** 验证陈旧读数保留末次文本并标记陈旧态，恢复新鲜后清除标记。 */
  it('陈旧读数保留最后已知文本并标记陈旧态，恢复新鲜值后清除标记', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow({ id: 'a1', labelText: '进气' })])
    layer.setValues({ a1: { value: 3.14, state: 'ok', isStale: true } })

    const label = (
      layer.group.children.find(
        (child) => child.type === 'Object3D' && 'element' in child,
      ) as unknown as { element: HTMLElement }
    ).element
    expect(label.textContent).toBe('进气 3.1 m/s')
    expect(label.dataset.stale).toBe('on')
    expect(label.style.borderStyle).toBe('dashed')
    expect(label.title).toContain('过期')

    layer.setValues({ a1: { value: 3.14, state: 'ok' } })
    expect(label.textContent).toBe('进气 3.1 m/s')
    expect(label.dataset.stale).toBeUndefined()
    expect(label.style.borderStyle).toBe('solid')
    expect(label.title).toBe('')
  })
})

/** 验证箭头尺寸随场景体量缩放及非法体量兜底。 */
describe('随模型体量缩放', () => {
  /** 验证更大场景体量下箭头长度同步增大。 */
  it('大模型上箭头跟着变长', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow()])
    layer.setWorldScale(100)
    const big = firstMesh(layer).scale.y
    layer.setWorldScale(1)
    const small = firstMesh(layer).scale.y

    expect(big).toBeGreaterThan(small)
  })

  /** 验证体量数值非法时回退默认缩放而不产生 NaN。 */
  it('对角线取不到时按 1 算，不产出 NaN 尺寸', () => {
    const layer = new ArrowLayer(null)
    layer.build([arrow()])
    layer.setWorldScale(Number.NaN)

    expect(Number.isNaN(firstMesh(layer).scale.y)).toBe(false)
  })
})
