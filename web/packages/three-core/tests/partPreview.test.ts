/** @fileoverview 验证独立部件预览的取景、装配去重、自转更新与不释放共享资源的生命周期契约。 */
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'
import type { TwinFocusView } from '@dt/twin-config'

import {
  createPartPreview,
  dropNestedObjects,
  fitDistance,
} from '../src/partPreview'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'

/** 测试用模拟模型结构。 */
interface FakeModel {
  root: THREE.Object3D
  pump: THREE.Mesh
  material: THREE.Material
}

/**
 * 判断三维对象是否为网格。
 * @param object 待判断的三维对象
 */
function isMesh(object: THREE.Object3D): object is THREE.Mesh {
  return object instanceof THREE.Mesh
}

/** 构造包含带位移祖先节点的模拟部件模型。 */
function buildModel(): FakeModel {
  const root = new THREE.Group()
  const shifted = new THREE.Group()
  shifted.position.set(10, 0, 0)
  const material = new THREE.MeshStandardMaterial({ color: '#ff0000' })
  const pump: THREE.Mesh = new THREE.Mesh(
    new THREE.BoxGeometry(2, 2, 2),
    material,
  )
  pump.name = 'pump'
  shifted.add(pump)
  root.add(shifted)
  root.updateMatrixWorld(true)
  return { root, pump, material }
}

/**
 * 创建独立部件预览测试夹具。
 * @param autoRotate 是否启用自动旋转
 */
function setup(autoRotate = false) {
  const model = buildModel()
  const container = document.createElement('div')
  const renderer = createHeadlessRenderer()
  const preview = createPartPreview({
    container,
    objects: [model.pump],
    autoRotate,
    renderer: () => renderer,
  })
  if (preview === null) throw new Error('预览没造出来')
  return { ...model, container, renderer, preview }
}

/**
 * 创建带自定义取景与平移开关的预览测试夹具。
 * @param view 初始聚焦机位配置
 * @param allowPan 是否允许右键平移
 */
function setupView(view: TwinFocusView | null, allowPan = false) {
  const model = buildModel()
  const renderer = createHeadlessRenderer()
  const preview = createPartPreview({
    container: document.createElement('div'),
    objects: [model.pump],
    autoRotate: false,
    view,
    allowPan,
    renderer: () => renderer,
  })
  if (preview === null) throw new Error('预览没造出来')
  preview.measure(600, 400)
  preview.frame(0)
  const camera = renderer.renders[0]?.camera
  if (!(camera instanceof THREE.PerspectiveCamera))
    throw new Error('没有透视相机')
  return { ...model, preview, renderer, camera }
}

/** 验证独立模型取景、快照转换、交互控制与异常机位回退。 */
describe('独立模型取景', () => {
  /** 验证右键平移仅在允许编辑位置时生效。 */
  it.each([false, true])('右键平移只在允许编辑位置时生效 %s', (allowPan) => {
    const { preview, renderer } = setupView(
      {
        position: [13, 4, 12],
        target: [11, 1, -2],
        fov: 67,
      },
      allowPan,
    )
    const canvas = renderer.domElement
    Object.defineProperty(canvas, 'clientHeight', { value: 400 })
    canvas.dispatchEvent(
      new PointerEvent('pointerdown', {
        pointerId: 1,
        pointerType: 'mouse',
        button: 2,
        clientX: 100,
        clientY: 100,
      }),
    )
    canvas.ownerDocument.dispatchEvent(
      new PointerEvent('pointermove', {
        pointerId: 1,
        pointerType: 'mouse',
        button: 2,
        clientX: 150,
        clientY: 100,
      }),
    )
    canvas.ownerDocument.dispatchEvent(
      new PointerEvent('pointerup', {
        pointerId: 1,
        pointerType: 'mouse',
        button: 2,
        clientX: 150,
        clientY: 100,
      }),
    )
    preview.frame(0)

    const moved = new THREE.Vector3(...preview.snapshot().target).distanceTo(
      new THREE.Vector3(11, 1, -2),
    )
    if (allowPan) expect(moved).toBeGreaterThan(0)
    else expect(moved).toBeLessThan(1e-6)
    preview.frameDefault()
    expect(preview.snapshot().target).toEqual([10, 0, 0])
    preview.dispose()
  })

  /** 验证快照输出将预览机位与注视点还原为世界坐标。 */
  it('独立预览快照把机位与注视点转换回世界坐标', () => {
    const { preview, camera } = setupView({
      position: [13, 4, 12],
      target: [11, 1, -2],
      fov: 67,
    })
    camera.position.set(6, 7, 8)
    preview.frame(0)

    const view = preview.snapshot()

    expect(
      new THREE.Vector3(...view.position).distanceTo(
        new THREE.Vector3(16, 7, 8),
      ),
    ).toBeLessThan(1e-6)
    expect(view.target).toEqual([11, 1, -2])
    expect(view.fov).toBe(67)
    const reopened = setupView(view)
    expect(reopened.camera.position.distanceTo(camera.position)).toBeLessThan(
      1e-6,
    )
    preview.dispose()
    reopened.preview.dispose()
  })

  /** 验证滚轮缩放反映在快照中且恢复默认会重新框选部件。 */
  it('滚轮调节后保存当前缩放，恢复默认重新框住部件', () => {
    const { preview, renderer, camera } = setupView({
      position: [13, 4, 12],
      target: [11, 1, -2],
      fov: 67,
    })
    const before = camera.position.distanceTo(new THREE.Vector3(1, 1, -2))
    renderer.domElement.dispatchEvent(new WheelEvent('wheel', { deltaY: -100 }))
    preview.frame(0)

    const view = preview.snapshot()
    expect(
      new THREE.Vector3(...view.position).distanceTo(
        new THREE.Vector3(...view.target),
      ),
    ).toBeLessThan(before)
    preview.frameDefault()
    preview.frame(0)

    expect(preview.snapshot().target).toEqual([10, 0, 0])
    expect(camera.fov).toBe(45)
    expect(camera.position.x / camera.position.z).toBeCloseTo(1)
    preview.dispose()
  })

  /** 验证未配置独立机位时采用默认自动取景。 */
  it('没保存独立机位时保留默认的自动取景', () => {
    const { preview, camera } = setupView(null)

    expect(camera.fov).toBe(45)
    expect(camera.position.x / camera.position.z).toBeCloseTo(1)
    expect(camera.position.y / camera.position.z).toBeCloseTo(0.7)
    preview.dispose()
  })

  /** 验证世界机位与注视点相对部件中心换算且视野跟随配置。 */
  it('世界机位与注视点一起减去部件中心，视野跟随配置', () => {
    const { preview, camera, pump } = setupView({
      position: [13, 4, 12],
      target: [11, 1, -2],
      fov: 67,
    })

    expect(
      camera.position.distanceTo(new THREE.Vector3(3, 4, 12)),
    ).toBeLessThan(1e-6)
    expect(
      camera
        .getWorldDirection(new THREE.Vector3())
        .distanceTo(new THREE.Vector3(-2, -3, -14).normalize()),
    ).toBeLessThan(1e-6)
    expect(camera.fov).toBe(67)
    expect(pump.getWorldPosition(new THREE.Vector3()).toArray()).toEqual([
      10, 0, 0,
    ])
    preview.dispose()
  })

  /** 验证容器尺寸变化后仍保持已配置的机位位置。 */
  it('已配置机位换舞台尺寸后仍保留取景', () => {
    const { preview, camera } = setupView({
      position: [13, 4, 12],
      target: [11, 1, -2],
      fov: 67,
    })
    const before = camera.position.clone()

    preview.measure(1400, 350)
    preview.frame(0)

    expect(camera.position.distanceTo(before)).toBeLessThan(1e-6)
    expect(camera.aspect).toBe(4)
    preview.dispose()
  })

  /** 验证远距离保存机位时扩展远裁剪面以避免裁切部件。 */
  it('远处保存的机位不会把整个部件裁掉', () => {
    const { preview, camera } = setupView({
      position: [10, 0, 100000],
      target: [10, 0, 0],
      fov: 45,
    })

    expect(camera.far).toBeGreaterThan(100002)
    expect(new THREE.Vector3(0, 0, -1).project(camera).z).toBeLessThan(1)
    preview.dispose()
  })

  /** 验证用户继续拉远镜头时远裁剪面同步扩大。 */
  it('用户继续拉远镜头时剪裁面跟着扩大', () => {
    const { preview, camera } = setupView({
      position: [10, 0, 100000],
      target: [10, 0, 0],
      fov: 45,
    })

    preview.releaseFraming()
    camera.position.multiplyScalar(3)
    preview.frame(0)

    expect(camera.far).toBeGreaterThan(300002)
    expect(new THREE.Vector3(0, 0, -1).project(camera).z).toBeLessThan(1)
    preview.dispose()
  })

  /** 验证非法或退化的机位配置回退至默认取景。 */
  it.each([
    { position: [1, 2, 3], target: [1, 2, 3], fov: 45 },
    { position: [Number.NaN, 2, 3], target: [0, 0, 0], fov: 45 },
    { position: [1, 2, 3], target: [0, Number.POSITIVE_INFINITY, 0], fov: 45 },
    { position: [1, 2, 3], target: [0, 0, 0], fov: 0 },
    { position: [1, 2, 3], target: [0, 0, 0], fov: 180 },
    { position: [1, 2, 3], target: [0, 0, 0], fov: Number.NaN },
  ] satisfies TwinFocusView[])('不可用的直接取景 %j 回退默认机位', (view) => {
    const { preview, camera } = setupView(view)

    expect(camera.fov).toBe(45)
    expect(camera.position.x).toBeGreaterThan(0)
    expect(camera.position.y).toBeGreaterThan(0)
    expect(camera.position.z).toBeGreaterThan(0)
    expect(camera.position.toArray().every(Number.isFinite)).toBe(true)
    preview.dispose()
  })
})

/** 验证预览场景装配、祖先变换烘焙、资源共用与创建失败处理。 */
describe('装配', () => {
  /** 验证半透明部件预览使用独立排序几何并在关闭时保留共享资源。 */
  it('半透明部件预览独占墙面排序几何，关闭时保留主场景资源', () => {
    const { pump, material } = buildModel()
    material.transparent = true
    material.opacity = 0.75
    material.depthWrite = false
    material.forceSinglePass = true
    const renderer = createHeadlessRenderer()
    const preview = createPartPreview({
      container: document.createElement('div'),
      objects: [pump],
      autoRotate: true,
      renderer: () => renderer,
    })
    if (preview === null) throw new Error('预览没造出来')
    preview.measure(300, 200)
    preview.frame(0)
    const clone = renderer.renders[0]?.scene.getObjectByName('pump')
    if (clone === undefined || !isMesh(clone)) throw new Error('没有部件克隆')
    expect(clone.geometry).not.toBe(pump.geometry)
    expect(clone.material).toBe(material)
    expect(clone.onBeforeRender === pump.onBeforeRender).toBe(false)
    let sharedDisposed = 0
    let cloneDisposed = 0
    pump.geometry.addEventListener('dispose', () => {
      sharedDisposed += 1
    })
    clone.geometry.addEventListener('dispose', () => {
      cloneDisposed += 1
    })

    preview.dispose()

    expect(sharedDisposed).toBe(0)
    expect(cloneDisposed).toBe(1)
  })

  /** 验证预览画布挂载至宿主容器并铺满定位。 */
  it('画布挂进宿主并铺满', () => {
    const { container, renderer } = setup()

    expect(container.contains(renderer.domElement)).toBe(true)
    expect(renderer.domElement.style.position).toBe('absolute')
  })

  /** 验证预览场景仅装配指定的目标部件。 */
  it('只装点名的那一个部件，别的东西一概不进来', () => {
    const { preview, renderer } = setup()
    preview.measure(300, 200)
    preview.frame(0)

    const scene = renderer.renders[0]?.scene
    let meshes = 0
    scene?.traverse((node) => {
      if (isMesh(node)) meshes += 1
    })
    expect(meshes).toBe(1)
  })

  /** 验证克隆件保留祖先变换以维持场上一致摆位。 */
  it('祖先的变换烘进克隆件，摆位与场上一致', () => {
    const { preview, renderer } = setup()
    preview.measure(300, 200)
    preview.frame(0)

    const scene = renderer.renders[0]?.scene
    const clone = scene?.getObjectByName('pump')
    expect(clone).toBeDefined()
    expect(clone?.getWorldPosition(new THREE.Vector3()).x).toBeCloseTo(0)
  })

  /** 验证预览部件共用主场景几何与材质而不复制副本。 */
  it('几何与材质与场上那份共用，不另复制一遍', () => {
    const { preview, renderer, material } = setup()
    preview.measure(300, 200)
    preview.frame(0)

    const clone = renderer.renders[0]?.scene.getObjectByName('pump')
    expect(clone !== undefined && isMesh(clone)).toBe(true)
    if (clone !== undefined && isMesh(clone)) {
      expect(clone.material).toBe(material)
    }
  })

  /** 验证空对象列表可安全创建并执行帧更新。 */
  it('一个对象都没有时也不炸', () => {
    const container = document.createElement('div')
    const preview = createPartPreview({
      container,
      objects: [],
      autoRotate: false,
      renderer: () => createHeadlessRenderer(),
    })

    expect(preview).not.toBeNull()
    expect(() => preview?.frame(0.016)).not.toThrow()
  })

  /** 验证无法创建渲染器时返回空值。 */
  it('环境造不出渲染器时给 null，不留半份', () => {
    const preview = createPartPreview({
      container: document.createElement('div'),
      objects: [],
      autoRotate: false,
      renderer: () => null,
    })

    expect(preview).toBeNull()
  })
})

/** 验证预览每帧自转行为与零尺寸容器容错。 */
describe('每帧', () => {
  /**
   * 查找场景中包含目标部件的舞台组对象。
   * @param scene 待查找的场景对象
   */
  function stageOf(scene: THREE.Object3D | undefined): THREE.Object3D {
    const found = scene?.children.find(
      (child) => child.getObjectByName('pump') !== undefined,
    )
    if (found === undefined) throw new Error('场景里没有装部件的那个组')
    return found
  }

  /** 验证启用自转时随帧推进改变旋转角度。 */
  it('自转开着时逐帧转一点', () => {
    const { preview, renderer } = setup(true)
    preview.measure(300, 200)
    preview.frame(0)
    const before = stageOf(renderer.renders[0]?.scene).rotation.y

    preview.frame(1)

    expect(stageOf(renderer.renders[1]?.scene).rotation.y).not.toBe(before)
  })

  /** 验证自转围绕部件中心进行且不偏离画幅中央。 */
  it('自转绕部件中心转，部件始终留在画面中央', () => {
    const { preview, renderer } = setup(true)
    preview.measure(300, 200)
    preview.frame(0)

    for (let step = 1; step <= 6; step += 1) {
      preview.frame(3)
      const stage = stageOf(renderer.renders[step]?.scene)
      const center = new THREE.Box3()
        .setFromObject(stage)
        .getCenter(new THREE.Vector3())
      expect(center.length()).toBeLessThan(1e-6)
    }
  })

  /** 验证关闭自转时保持部件静止。 */
  it('自转关着时一动不动', () => {
    const { preview, renderer } = setup(false)
    preview.measure(300, 200)
    preview.frame(1)
    preview.frame(1)

    const scene = renderer.renders[1]?.scene
    let spun = 0
    scene?.traverse((node) => {
      if (node.rotation.y !== 0) spun += 1
    })
    expect(spun).toBe(0)
  })

  /** 验证容器尺寸为零时夹紧为最小有效尺寸避免投影异常。 */
  it('尺寸为零时不让投影矩阵变 NaN', () => {
    const { preview, renderer } = setup()

    preview.measure(0, 0)

    expect(renderer.sizes[0]).toEqual({ width: 1, height: 1 })
  })
})

/** 验证预览释放时清理画布与渲染上下文且不释放共享资源。 */
describe('释放', () => {
  /** 验证释放操作移除画布并销毁渲染器与上下文。 */
  it('画布摘掉、上下文主动丢掉', () => {
    const { preview, container, renderer } = setup()

    preview.dispose()

    expect(container.childElementCount).toBe(0)
    expect(renderer.disposeCount).toBe(1)
    expect(renderer.forceContextLossCount).toBe(1)
  })

  /** 验证释放操作不销毁与主场景共用的几何与材质。 */
  it('共用的几何与材质一个都不释放', () => {
    const { preview, pump, material } = setup()
    const geometry = pump.geometry
    let disposed = 0
    geometry.addEventListener('dispose', () => {
      disposed += 1
    })
    material.addEventListener('dispose', () => {
      disposed += 1
    })

    preview.dispose()

    expect(disposed).toBe(0)
  })
})

/** 验证嵌套对象清单的祖先包含去重规则。 */
describe('父件带着后代一起摆进来', () => {
  /** 验证祖先已存在于清单时移除其后代对象。 */
  it('祖先已经在清单里的丢掉', () => {
    const parent = new THREE.Group()
    const child = new THREE.Mesh()
    const deep = new THREE.Mesh()
    child.add(deep)
    parent.add(child)

    expect(dropNestedObjects([parent, child, deep])).toEqual([parent])
  })

  /** 验证重复出现的同一对象仅保留一份。 */
  it('重复列到的同一个对象只留一份', () => {
    const mesh = new THREE.Mesh()

    expect(dropNestedObjects([mesh, mesh])).toEqual([mesh])
  })

  /** 验证无嵌套关系的兄弟对象全部保留且次序不变。 */
  it('互不相干的兄弟一个都不丢，次序照旧', () => {
    const root = new THREE.Group()
    const left = new THREE.Mesh()
    const right = new THREE.Mesh()
    root.add(left, right)

    expect(dropNestedObjects([left, right])).toEqual([left, right])
  })
})

/** 验证舞台宽高比变化时自动取景与用户接管后的保持策略。 */
describe('换宽高比时的取景', () => {
  /** 构造用于校验宽高比响应的长条形部件预览夹具。 */
  function longPart() {
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(20, 2, 4),
      new THREE.MeshStandardMaterial(),
    )
    const renderer = createHeadlessRenderer()
    const preview = createPartPreview({
      container: document.createElement('div'),
      objects: [mesh],
      autoRotate: false,
      renderer: () => renderer,
    })
    if (preview === null) throw new Error('预览没造出来')
    return { preview, renderer }
  }

  /**
   * 调整预览尺寸并渲染一帧后返回相机位置。
   * @param preview 部件预览实例
   * @param renderer 无头渲染器实例
   * @param width 目标宽度
   * @param height 目标高度
   */
  function eyeAfter(
    preview: ReturnType<typeof setup>['preview'],
    renderer: ReturnType<typeof setup>['renderer'],
    width: number,
    height: number,
  ): THREE.Vector3 {
    preview.measure(width, height)
    preview.frame(0)
    const last = renderer.renders[renderer.renders.length - 1]
    if (last === undefined) throw new Error('没有画过一帧')
    return last.camera.position.clone()
  }

  /** 验证用户未操作镜头前舞台宽高比变化会重新取景。 */
  it('还没人碰过镜头时，舞台一变就重新取景', () => {
    const { preview, renderer } = longPart()

    const square = eyeAfter(preview, renderer, 400, 400)
    const wide = eyeAfter(preview, renderer, 1200, 400)

    expect(wide.length()).toBeLessThan(square.length())
  })

  /** 验证用户接管镜头后舞台宽高比变化不再覆盖当前视角。 */
  it('用户接管镜头之后就不再动它', () => {
    const { preview, renderer } = longPart()
    const before = eyeAfter(preview, renderer, 400, 400)

    preview.releaseFraming()
    const after = eyeAfter(preview, renderer, 1200, 400)

    expect(after.distanceTo(before)).toBeLessThan(1e-6)
  })
})

/** 验证不同舞台宽高比与部件朝向下的取景距离计算。 */
describe('取景距离', () => {
  /** 构造长条形测试包围盒。 */
  function unitBox(): THREE.Box3 {
    return new THREE.Box3(
      new THREE.Vector3(-10, -1, -2),
      new THREE.Vector3(10, 1, 2),
    )
  }

  /**
   * 构造指定宽高比的测试透视相机。
   * @param aspect 视口宽高比
   */
  function cameraAt(aspect: number): THREE.PerspectiveCamera {
    return new THREE.PerspectiveCamera(45, aspect, 0.1, 100)
  }

  /** 验证视口越宽时同一长条形部件的取景距离越近。 */
  it('舞台越宽，相机凑得越近', () => {
    const box = unitBox()

    expect(fitDistance(cameraAt(2.4), box)).toBeLessThan(
      fitDistance(cameraAt(1), box),
    )
  })

  /** 验证水平旋转后的同一部件保持相同的取景距离。 */
  it('横着摆与竖着摆的同一个部件，取景距离相同', () => {
    const lying = new THREE.Box3(
      new THREE.Vector3(-10, -1, -2),
      new THREE.Vector3(10, 1, 2),
    )
    const turned = new THREE.Box3(
      new THREE.Vector3(-2, -1, -10),
      new THREE.Vector3(2, 1, 10),
    )

    expect(fitDistance(cameraAt(1.6), lying)).toBeCloseTo(
      fitDistance(cameraAt(1.6), turned),
      6,
    )
  })

  /** 验证细高部件按高度约束计算取景距离。 */
  it('又高又窄的部件按高度取景', () => {
    const tower = new THREE.Box3(
      new THREE.Vector3(-0.5, -20, -0.5),
      new THREE.Vector3(0.5, 20, 0.5),
    )
    const halfFov = THREE.MathUtils.degToRad(45) / 2

    expect(fitDistance(cameraAt(2), tower)).toBeGreaterThan(
      20 / Math.tan(halfFov),
    )
  })
  /** 验证斜俯视角度下包围盒八个顶点均位于画幅内。 */
  it('斜俯视时，机体和底座的包围盒四角都留在画幅内', () => {
    const camera = cameraAt(1.55)
    const box = new THREE.Box3(
      new THREE.Vector3(-1.46, -0.84, -0.8),
      new THREE.Vector3(1.46, 0.84, 0.8),
    )
    camera.position
      .set(1, 0.7, 1)
      .normalize()
      .multiplyScalar(fitDistance(camera, box))
    camera.lookAt(0, 0, 0)
    camera.updateProjectionMatrix()
    camera.updateMatrixWorld()
    for (const x of [box.min.x, box.max.x])
      for (const y of [box.min.y, box.max.y])
        for (const z of [box.min.z, box.max.z]) {
          const p = new THREE.Vector3(x, y, z).project(camera)
          expect(Math.max(Math.abs(p.x), Math.abs(p.y))).toBeLessThan(0.95)
        }
  })
})
