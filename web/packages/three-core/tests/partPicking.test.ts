/** @fileoverview 验证视口点击手势判别与射线拾取对可见性的过滤契约。 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { ClickGesture, DRAG_SLOP_PX, pickObject } from '../src/partPicking'

/**
 * 构造仅含坐标信息的模拟指针事件。
 * @param x 指针屏幕 X 坐标
 * @param y 指针屏幕 Y 坐标
 */
function pointer(x: number, y: number): PointerEvent {
  return { clientX: x, clientY: y } as unknown as PointerEvent
}

/** 构造固定尺寸的模拟视口容器元素。 */
function viewport(): HTMLElement {
  const element = document.createElement('div')
  element.getBoundingClientRect = () =>
    ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect
  return element
}

/** 构造位于正 Z 轴且朝向原点的测试相机。 */
function camera(): THREE.PerspectiveCamera {
  const cam = new THREE.PerspectiveCamera(45, 1, 0.1, 100)
  cam.position.set(0, 0, 10)
  cam.lookAt(0, 0, 0)
  cam.updateMatrixWorld(true)
  return cam
}

/**
 * 创建指定名称的立方体测试网格。
 * @param name 网格名称
 */
function boxAt(name: string): THREE.Mesh {
  const mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    new THREE.MeshBasicMaterial(),
  )
  mesh.name = name
  return mesh
}

/** 验证点击手势识别对微小抖动、拖拽、重复释放与取消的处理。 */
describe('拖拽不算点击', () => {
  /** 验证原地按下并松手识别为点击。 */
  it('原地按下再松手是点击', () => {
    const gesture = new ClickGesture()
    gesture.down(pointer(10, 10))

    expect(gesture.isClick(pointer(10, 10))).toBe(true)
  })

  /** 验证移动距离未超过阈值时仍识别为点击。 */
  it('手抖几像素仍算点击', () => {
    const gesture = new ClickGesture()
    gesture.down(pointer(10, 10))

    expect(gesture.isClick(pointer(10 + DRAG_SLOP_PX, 10))).toBe(true)
  })

  /** 验证移动距离超过阈值后松手不识别为点击。 */
  it('拖出阈值之后松手不算点击', () => {
    const gesture = new ClickGesture()
    gesture.down(pointer(10, 10))

    expect(gesture.isClick(pointer(200, 200))).toBe(false)
  })

  /** 验证未先按下直接松手不识别为点击。 */
  it('没按下就松手不算点击', () => {
    expect(new ClickGesture().isClick(pointer(10, 10))).toBe(false)
  })

  /** 验证同一次按下仅兑现一次点击判定。 */
  it('同一次按下只兑现一次，松两回不会算两次点击', () => {
    const gesture = new ClickGesture()
    gesture.down(pointer(10, 10))
    gesture.isClick(pointer(10, 10))

    expect(gesture.isClick(pointer(10, 10))).toBe(false)
  })

  /** 验证手势被取消后松手不识别为点击。 */
  it('取消之后松手不算点击', () => {
    const gesture = new ClickGesture()
    gesture.down(pointer(10, 10))
    gesture.cancel()

    expect(gesture.isClick(pointer(10, 10))).toBe(false)
  })
})

/** 验证射线拾取命中规则与隐藏对象过滤行为。 */
describe('射线拾取', () => {
  /** 验证点击视口中心命中原点处网格。 */
  it('点在正中央命中那个方块', () => {
    const root = new THREE.Group()
    const box = boxAt('pump')
    root.add(box)
    root.updateMatrixWorld(true)

    expect(pickObject(pointer(50, 50), viewport(), camera(), root)).toBe(box)
  })

  /** 验证点击空白区域返回空结果。 */
  it('点在空处什么都不命中', () => {
    const root = new THREE.Group()
    root.add(boxAt('pump'))
    root.updateMatrixWorld(true)

    expect(pickObject(pointer(0, 0), viewport(), camera(), root)).toBeNull()
  })

  /** 验证不可见对象不会被射线拾取命中。 */
  it('隐藏的对象点不中', () => {
    const root = new THREE.Group()
    const box = boxAt('pump')
    box.visible = false
    root.add(box)
    root.updateMatrixWorld(true)

    expect(pickObject(pointer(50, 50), viewport(), camera(), root)).toBeNull()
  })

  /** 验证祖先节点隐藏时其子网格同样不会被拾取。 */
  it('祖先被隐藏时，子网格也点不中', () => {
    const root = new THREE.Group()
    const holder = new THREE.Group()
    holder.name = 'pump'
    holder.visible = false
    holder.add(boxAt('inner'))
    root.add(holder)
    root.updateMatrixWorld(true)

    expect(pickObject(pointer(50, 50), viewport(), camera(), root)).toBeNull()
  })

  /** 验证前方对象隐藏时可穿透命中后方可见对象。 */
  it('前面的被藏起来时，命中它后面那一个', () => {
    const root = new THREE.Group()
    const front = boxAt('front')
    front.position.set(0, 0, 3)
    front.visible = false
    const back = boxAt('back')
    root.add(front, back)
    root.updateMatrixWorld(true)

    expect(pickObject(pointer(50, 50), viewport(), camera(), root)).toBe(back)
  })
})
