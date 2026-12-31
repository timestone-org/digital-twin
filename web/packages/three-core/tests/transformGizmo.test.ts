/** @fileoverview 坐标轴手柄的挂载收起、拖动锁控、变更回写、朝向旋转换算与资源释放测试。 */
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createSceneCore, type SceneCore } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'
import {
  TransformGizmo,
  type GizmoChange,
  type GizmoTarget,
} from '../src/transformGizmo'

const living: TransformGizmo[] = []

/** 创建挂载了无头场景与坐标轴手柄的测试环境。 */
function setup() {
  const container = document.createElement('div')
  document.body.append(container)
  const core: SceneCore = createSceneCore({
    container,
    renderer: createHeadlessRenderer(),
  })
  const changes: GizmoChange[] = []
  const ends = vi.fn()
  const gizmo = new TransformGizmo({
    core,
    onChange: (change) => changes.push(change),
    onDragEnd: ends,
  })
  living.push(gizmo)
  return { gizmo, core, changes, ends }
}

/**
 * 向手柄内部控制器派发拖动状态变化事件。
 * @param gizmo 目标坐标轴手柄实例
 * @param value 是否处于拖动状态
 */
function emitDragging(gizmo: TransformGizmo, value: boolean): void {
  const controls = Reflect.get(gizmo, 'controls') as THREE.EventDispatcher
  controls.dispatchEvent({ type: 'dragging-changed', value } as never)
}

/**
 * 向手柄内部控制器派发对象变更事件。
 * @param gizmo 目标坐标轴手柄实例
 */
function emitObjectChange(gizmo: TransformGizmo): void {
  const controls = Reflect.get(gizmo, 'controls') as THREE.EventDispatcher
  controls.dispatchEvent({ type: 'objectChange' } as never)
}

/**
 * 获取手柄绑定用于同步变换的替身对象。
 * @param gizmo 目标坐标轴手柄实例
 */
function proxyOf(gizmo: TransformGizmo): THREE.Object3D {
  return Reflect.get(gizmo, 'proxy') as THREE.Object3D
}

// 测试用锚点手柄目标
const ANCHOR: GizmoTarget = {
  kind: 'anchors',
  id: 'a1',
  position: [1, 2, 3],
  direction: null,
  rotation: null,
}

// 测试用箭头手柄目标
const ARROW: GizmoTarget = {
  kind: 'arrows',
  id: 'r1',
  position: [0, 0, 0],
  direction: [1, 0, 0],
  rotation: null,
}

// 测试用信息牌手柄目标
const PANEL: GizmoTarget = {
  kind: 'panels',
  id: 'n1',
  position: [0, 0, 0],
  direction: null,
  rotation: [0, 90, 0],
}

afterEach(() => {
  for (const gizmo of living.splice(0)) gizmo.dispose()
})

/** 验证坐标轴手柄的挂载显示与收起行为。 */
describe('挂与收', () => {
  /** 验证挂载目标后手柄可见且替身移动到目标位置。 */
  it('挂上之后手柄画出来，替身摆到实体位置', () => {
    const { gizmo } = setup()

    gizmo.attach(ANCHOR)

    expect(gizmo.isShown).toBe(true)
    expect(proxyOf(gizmo).position.toArray()).toEqual([1, 2, 3])
  })

  /** 验证传入空目标时隐藏并收起手柄。 */
  it('给 null 就收起', () => {
    const { gizmo } = setup()
    gizmo.attach(ANCHOR)

    gizmo.attach(null)

    expect(gizmo.isShown).toBe(false)
  })

  /** 验证替身对象仅作为无几何体的活动变换节点。 */
  it('替身自己不可见，只借它的位置给手柄', () => {
    const { gizmo } = setup()

    gizmo.attach(ANCHOR)

    expect(proxyOf(gizmo).visible).toBe(true)
    expect(proxyOf(gizmo).children).toHaveLength(0)
  })
})

/** 验证拖动期间轨道控制锁定、结束信号与重挂保护。 */
describe('拖动', () => {
  /** 验证拖动期间禁用轨道控制并在结束时恢复启用。 */
  it('拖动时关掉轨道控制，松手再打开', () => {
    const { gizmo, core } = setup()
    gizmo.attach(ANCHOR)

    emitDragging(gizmo, true)
    expect(core.controls.enabled).toBe(false)

    emitDragging(gizmo, false)
    expect(core.controls.enabled).toBe(true)
  })

  /** 验证宿主禁止启用轨道控制时拖动结束仍保持禁用。 */
  it('宿主说不许开时，松手也不开回轨道控制', () => {
    const container = document.createElement('div')
    document.body.append(container)
    const core = createSceneCore({
      container,
      renderer: createHeadlessRenderer(),
    })
    core.controls.enabled = false
    const gizmo = new TransformGizmo({
      core,
      onChange: () => undefined,
      onDragEnd: () => undefined,
      orbitAllowed: () => false,
    })
    living.push(gizmo)
    gizmo.attach(ANCHOR)

    emitDragging(gizmo, true)
    emitDragging(gizmo, false)

    expect(core.controls.enabled).toBe(false)
  })

  /** 验证正常拖动结束时仅触发一次结束回调。 */
  it('松手时发一次结束信号，供宿主合并撤销', () => {
    const { gizmo, ends } = setup()
    gizmo.attach(ANCHOR)

    emitDragging(gizmo, true)
    emitDragging(gizmo, false)

    expect(ends).toHaveBeenCalledTimes(1)
  })

  /** 验证未进入拖动状态时收到结束事件不触发结束回调。 */
  it('没拖过就收到 false 时不发结束信号', () => {
    const { gizmo, ends } = setup()
    gizmo.attach(ANCHOR)

    emitDragging(gizmo, false)

    expect(ends).not.toHaveBeenCalled()
  })

  /** 验证拖动进行中忽略重新挂载以保持当前拖动位置。 */
  it('拖动中不许重挂', () => {
    const { gizmo } = setup()
    gizmo.attach(ANCHOR)
    emitDragging(gizmo, true)
    proxyOf(gizmo).position.set(9, 9, 9)

    gizmo.attach(ANCHOR)

    expect(proxyOf(gizmo).position.toArray()).toEqual([9, 9, 9])
  })
})

/** 验证手柄变换变更回传给宿主的过滤与映射行为。 */
describe('回写', () => {
  /** 验证用户移动替身后按新坐标触发变更回调。 */
  it('用户拖出来的位置原样回传', () => {
    const { gizmo, changes } = setup()
    gizmo.attach(ANCHOR)

    proxyOf(gizmo).position.set(4, 5, 6)
    emitObjectChange(gizmo)

    expect(changes).toEqual([
      {
        kind: 'anchors',
        id: 'a1',
        position: [4, 5, 6],
        direction: null,
        rotation: null,
      },
    ])
  })

  /** 验证程序挂载设置替身位置时不会触发回写回调。 */
  it('程序摆替身那一下不回传', () => {
    const { gizmo, changes } = setup()

    gizmo.attach(ANCHOR)

    expect(changes).toEqual([])
  })

  /** 验证未挂载目标时对象变更事件被忽略。 */
  it('没挂任何东西时的 objectChange 被忽略', () => {
    const { gizmo, changes } = setup()

    emitObjectChange(gizmo)

    expect(changes).toEqual([])
  })

  /** 验证无方向属性实体回传的方向字段为空值。 */
  it('没有朝向的实体回传 direction 为 null', () => {
    const { gizmo, changes } = setup()
    gizmo.attach(ANCHOR)

    emitObjectChange(gizmo)

    expect(changes[0]?.direction).toBeNull()
  })
})

/** 验证箭头方向与手柄姿态之间的往返换算。 */
describe('箭头朝向', () => {
  /** 验证箭头方向在挂载与读取后保持一致。 */
  it('挂上时把朝向换成替身的姿态，再读回来不失真', () => {
    const { gizmo, changes } = setup()

    gizmo.attach(ARROW, 'rotate')
    emitObjectChange(gizmo)

    const direction = changes[0]?.direction
    expect(direction?.[0]).toBeCloseTo(1)
    expect(direction?.[1]).toBeCloseTo(0)
    expect(direction?.[2]).toBeCloseTo(0)
  })

  /** 验证负 Y 方向箭头能够稳定完成姿态往返换算。 */
  it('朝向正好是 -Y 时也能稳定换算回来', () => {
    const { gizmo, changes } = setup()

    gizmo.attach({ ...ARROW, direction: [0, -1, 0] }, 'rotate')
    emitObjectChange(gizmo)

    const direction = changes[0]?.direction
    expect(direction?.[1]).toBeCloseTo(-1)
  })

  /** 验证零方向向量按未配置处理并保持单位姿态。 */
  it('零向量当没配，替身保持单位姿态', () => {
    const { gizmo } = setup()

    gizmo.attach({ ...ARROW, direction: [0, 0, 0] }, 'rotate')

    expect(proxyOf(gizmo).quaternion.equals(new THREE.Quaternion())).toBe(true)
  })
})

/** 验证信息牌欧拉旋转角与手柄姿态之间的往返换算。 */
describe('信息牌旋转', () => {
  /** 验证信息牌欧拉角在挂载与读取后保持一致。 */
  it('挂上时把欧拉角换成替身的姿态，再读回来不失真', () => {
    const { gizmo, changes } = setup()

    gizmo.attach(PANEL, 'rotate')
    emitObjectChange(gizmo)

    const rotation = changes[0]?.rotation
    expect(rotation?.[0]).toBeCloseTo(0)
    expect(rotation?.[1]).toBeCloseTo(90)
    expect(rotation?.[2]).toBeCloseTo(0)
  })

  /** 验证用户旋转信息牌后按角度制回传完整变更记录。 */
  it('用户转出来的姿态按度写回', () => {
    const { gizmo, changes } = setup()
    gizmo.attach({ ...PANEL, rotation: [0, 0, 0] }, 'rotate')

    proxyOf(gizmo).quaternion.setFromEuler(
      new THREE.Euler(0, 0, Math.PI / 2, 'XYZ'),
    )
    emitObjectChange(gizmo)

    expect(changes[0]?.rotation?.[2]).toBeCloseTo(90)
    expect(changes[0]?.position).toEqual([0, 0, 0])
  })

  /** 验证非信息牌实体回传的旋转字段恒为空值。 */
  it('锚点与箭头的改动里旋转恒为 null', () => {
    const { gizmo, changes } = setup()
    gizmo.attach(ARROW, 'rotate')

    emitObjectChange(gizmo)

    expect(changes[0]?.rotation).toBeNull()
  })
})

/** 验证手柄释放时的场景节点清理行为。 */
describe('释放', () => {
  /** 验证释放手柄后从场景移除手柄与替身对象。 */
  it('卸载后手柄与替身都从场景里摘走', () => {
    const { gizmo, core } = setup()
    gizmo.attach(ANCHOR)

    gizmo.dispose()

    expect(core.scene.getObjectByName('twin-gizmo')).toBeUndefined()
    expect(core.scene.getObjectByName('twin-gizmo-proxy')).toBeUndefined()
  })
})
