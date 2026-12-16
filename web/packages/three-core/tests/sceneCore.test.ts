/**
 * @fileoverview 守场景内核的装配与销毁契约：两层画布挂进宿主、宿主高度为 0 时
 * 相机不出 NaN、取景跟着包围盒收紧剪裁面、`disposeScene` 把每一类资源都释放到。
 */
import * as THREE from 'three'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  applyCameraPose,
  applyModelPlacement,
  boundingDiagonal,
  clampPixelRatio,
  createSceneCore,
  createWebGLRenderer,
  disposeScene,
  disposeSceneGraph,
  effectivePixelRatio,
  frameObject,
  horizontalSpanOf,
  renderScene,
  resizeScene,
  type SceneCore,
} from '../src/sceneCore'
import {
  createHeadlessRenderer,
  type HeadlessRenderer,
} from '../src/testing/createHeadlessRenderer'

let container: HTMLDivElement

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
})

afterEach(() => {
  vi.restoreAllMocks()
  container.remove()
})

function mount(): { core: SceneCore; renderer: HeadlessRenderer } {
  const renderer = createHeadlessRenderer()
  return { core: createSceneCore({ container, renderer }), renderer }
}

function texturedMesh(): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial()
  material.map = new THREE.Texture()
  return new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material)
}

describe('三层画布的挂载位置', () => {
  // ⚠ 这一条守的是「视点切换 / 漫游 / 工具条看得见却点不动」：画布 append 在
  // 覆盖层之后时，同为 auto 层叠的定位兄弟按树序绘制，吃指针的 canvas 就盖在
  // 控件上面，而画面上一点异样都没有
  it('垫在宿主原有内容之前，控件仍在画布之上', () => {
    const hud = document.createElement('div')
    container.append(hud)
    const { core } = mount()

    const order = [...container.children]
    expect(order.indexOf(core.renderer.domElement)).toBeLessThan(
      order.indexOf(hud),
    )
    expect(order.indexOf(core.labelRenderer.domElement)).toBeLessThan(
      order.indexOf(hud),
    )
    expect(order.indexOf(core.spatialRenderer.domElement)).toBeLessThan(
      order.indexOf(hud),
    )
    expect(order.at(-1)).toBe(hud)
  })

  // 三层之间的先后不能颠倒：canvas 在最下，3D 的 DOM 层在最上
  it('信息牌夹在场景底层和前景之间，标签保持在顶层', () => {
    const { core } = mount()

    expect([...container.children]).toEqual([
      core.panelCompositor.element,
      core.spatialRenderer.domElement,
      core.renderer.domElement,
      core.labelRenderer.domElement,
    ])
  })
})

describe('渲染器工厂', () => {
  it('环境没有 WebGL 时返回 null 而不是抛错', () => {
    expect(createWebGLRenderer()).toBeNull()
  })

  it('像素比按上限夹取', () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(3)

    expect(clampPixelRatio()).toBe(2)
    expect(clampPixelRatio(1)).toBe(1)
  })

  it('像素比拿不到时按 1 算', () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(0)

    expect(clampPixelRatio()).toBe(1)
  })
})

describe('场景装配', () => {
  it('模型使用 AgX 色彩变换和线性曝光 1', () => {
    const { core, renderer } = mount()
    expect(Reflect.get(renderer, 'toneMapping')).toBe(THREE.AgXToneMapping)
    expect(Reflect.get(renderer, 'toneMappingExposure')).toBe(1)
    disposeScene(core)
  })

  it('环境光加载后提供金属反射并关闭额外补光', async () => {
    const texture = new THREE.Texture()
    const core = createSceneCore({
      container,
      renderer: createHeadlessRenderer(),
      environmentLoader: () => Promise.resolve(texture),
    })
    await vi.waitFor(() => expect(core.scene.environment).toBe(texture))
    expect(texture.mapping).toBe(THREE.EquirectangularReflectionMapping)
    expect(core.scene.getObjectByName('twin-lighting')?.visible).toBe(false)
    disposeScene(core)
  })

  it('两层画布都挂进宿主，标签层不吃指针事件', () => {
    const { core } = mount()

    expect(core.renderer.domElement.parentElement).toBe(container)
    expect(core.labelRenderer.domElement.parentElement).toBe(container)
    expect(core.renderer.domElement.style.pointerEvents).toBe('auto')
    expect(core.labelRenderer.domElement.style.pointerEvents).toBe('none')
  })

  it('灯光与模型挂载点都在场景里', () => {
    const { core } = mount()

    expect(core.scene.getObjectByName('twin-lighting')?.children).toHaveLength(
      4,
    )
    expect(core.scene.getObjectByName('twin-model-root')).toBe(core.modelRoot)
  })

  it('控制器绑在 canvas 上并跟着相机', () => {
    const { core } = mount()

    expect(core.controls.domElement).toBe(core.renderer.domElement)
    expect(core.controls.object).toBe(core.camera)
  })
})

describe('尺寸与渲染', () => {
  it('按宿主尺寸重算相机纵横比与两层画布', () => {
    const { core, renderer } = mount()

    resizeScene(core, 800, 400)

    expect(core.camera.aspect).toBe(2)
    expect(renderer.sizes.at(-1)).toEqual({ width: 800, height: 400 })
    expect(core.labelRenderer.getSize()).toEqual({ width: 800, height: 400 })
  })

  it('宿主高度为 0 时按 1 兜底，纵横比不出 Infinity', () => {
    const { core } = mount()

    resizeScene(core, 800, 0)

    expect(core.camera.aspect).toBe(800)
    expect(Number.isFinite(core.camera.projectionMatrix.elements[0])).toBe(true)
  })

  it('渲染一帧把同一份场景与相机交给两层渲染器', () => {
    const { core, renderer } = mount()
    const labelRender = vi.spyOn(core.labelRenderer, 'render')

    renderScene(core)

    expect(renderer.renders).toHaveLength(1)
    expect(renderer.renders[0]?.scene).toBe(core.scene)
    expect(renderer.renders[0]?.camera).toBe(core.camera)
    expect(labelRender).toHaveBeenCalledTimes(1)
  })

  // ⚠ 两个 CSS 渲染器每帧都会把传进去的树整个递归一遍、还各自再
  //   `updateMatrixWorld` 一次。传整个 scene 的话，一棵几千节点的模型每帧被白走
  //   四遍，表现只是「模型一大就掉帧」
  it('给了覆盖层根时，两个 CSS 渲染器只走它，不走整个 scene', () => {
    const { core, renderer } = mount()
    const overlay = new THREE.Scene()
    core.scene.add(overlay)
    const labelRender = vi.spyOn(core.labelRenderer, 'render')
    const spatialRender = vi.spyOn(core.spatialRenderer, 'render')

    renderScene(core, overlay)

    expect(labelRender.mock.calls[0]?.[0]).toBe(overlay)
    expect(spatialRender.mock.calls[0]?.[0]).toBe(overlay)
    // WebGL 那一层照旧画整个场景，模型不在覆盖层里
    expect(renderer.renders[0]?.scene).toBe(core.scene)
  })

  it('不给覆盖层根时退回整个 scene', () => {
    const { core } = mount()
    const labelRender = vi.spyOn(core.labelRenderer, 'render')

    renderScene(core)

    expect(labelRender.mock.calls[0]?.[0]).toBe(core.scene)
  })
})

describe('模型摆放与取景', () => {
  it('旋转角从度换成弧度，缩放与位移原样落到模型根上', () => {
    const root = new THREE.Group()

    applyModelPlacement(root, {
      scale: 2,
      position: [1, 2, 3],
      rotation: [90, 0, 180],
    })

    expect(root.scale.x).toBe(2)
    expect(root.position.toArray()).toEqual([1, 2, 3])
    expect(root.rotation.x).toBeCloseTo(1.5708, 4)
    expect(root.rotation.y).toBe(0)
    expect(root.rotation.z).toBeCloseTo(3.1416, 4)
  })

  it('空对象的包围盒对角线是 0', () => {
    expect(boundingDiagonal(new THREE.Group())).toBe(0)
  })

  it('边长 2 的立方体对角线是 2√3', () => {
    expect(boundingDiagonal(texturedMesh())).toBeCloseTo(3.4641, 3)
  })

  it('水平跨度只量两条水平轴，且跟着世界变换走', () => {
    const mesh = texturedMesh()
    mesh.position.set(10, 5, -6)
    expect(horizontalSpanOf(mesh)).toEqual({
      minX: 9,
      maxX: 11,
      minZ: -7,
      maxZ: -5,
    })
  })

  // ⚠ 给 null 而不是零跨度：调用方要能区分「量出来在原点」与「压根没量到」
  it('没有几何时水平跨度给 null，不给一个零跨度的盒', () => {
    expect(horizontalSpanOf(new THREE.Group())).toBeNull()
  })

  it('取景把相机拉到包围球之外并收紧剪裁面', () => {
    const { core } = mount()

    frameObject(core, texturedMesh())

    expect(core.camera.position.length()).toBeGreaterThan(Math.sqrt(3))
    expect(core.controls.target.toArray()).toEqual([0, 0, 0])
    expect(core.camera.near).toBeCloseTo(0.01, 6)
    expect(core.camera.far).toBeCloseTo(core.camera.position.length() * 20)
  })

  it.each([0.45, 1.78])(
    '宽高比 %s 时长厂房完整入画并有效利用视口',
    (aspect) => {
      const { core } = mount()
      resizeScene(core, Math.round(aspect * 1000), 1000)
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(60, 5, 8))
      mesh.position.set(43, -8, 17)
      frameObject(core, mesh)
      core.camera.updateMatrixWorld()

      const corners: THREE.Vector3[] = []
      for (const x of [-30, 30]) {
        for (const y of [-2.5, 2.5]) {
          for (const z of [-4, 4]) {
            corners.push(
              new THREE.Vector3(x, y, z)
                .add(mesh.position)
                .project(core.camera),
            )
          }
        }
      }
      const extent = Math.max(
        ...corners.map((p) => Math.max(Math.abs(p.x), Math.abs(p.y))),
      )
      expect(extent).toBeLessThan(0.92)
      expect(extent).toBeGreaterThan(0.75)
      for (const corner of corners) expect(Math.abs(corner.z)).toBeLessThan(1)
      expect(core.controls.target.distanceTo(mesh.position)).toBeCloseTo(0)
      disposeScene(core)
    },
  )

  it('空包围盒不动相机', () => {
    const { core } = mount()
    const before = core.camera.position.toArray()

    frameObject(core, new THREE.Group())

    expect(core.camera.position.toArray()).toEqual(before)
  })

  it('自动取景跟随异步变窄和变宽的视口，拖动接管后保持当前位置', () => {
    const { core } = mount()
    const model = new THREE.Mesh(new THREE.BoxGeometry(60, 5, 8))
    resizeScene(core, 960, 600)
    frameObject(core, model)
    const wide = core.camera.position.clone()
    resizeScene(core, 300, 600)
    const narrow = core.camera.position.clone()
    expect(narrow.length()).toBeGreaterThan(wide.length() * 2)
    resizeScene(core, 960, 600)
    expect(core.camera.position.distanceTo(wide)).toBeCloseTo(0)
    core.controls.dispatchEvent({ type: 'start' })
    resizeScene(core, 300, 600)
    expect(core.camera.position.distanceTo(wide)).toBeCloseTo(0)
    disposeScene(core)
  })

  it('异步尺寸变化保留已经应用的视点', () => {
    const { core } = mount()
    frameObject(core, texturedMesh())
    applyCameraPose(core, { position: [7, 1, 3], target: [1, 1, -1], fov: 62 })
    resizeScene(core, 300, 600)
    expect(core.camera.position.toArray()).toEqual([7, 1, 3])
    expect(core.controls.target.toArray()).toEqual([1, 1, -1])
    expect(core.camera.fov).toBe(62)
    disposeScene(core)
  })

  it('自转取景在长厂房转过一整圈时仍能看到所有角点', () => {
    const { core } = mount()
    resizeScene(core, 640, 720)
    core.controls.autoRotate = true
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(65, 3, 4))
    frameObject(core, mesh)
    core.camera.updateMatrixWorld()
    for (let step = 0; step < 36; step++) {
      mesh.rotation.y = THREE.MathUtils.degToRad(step * 10)
      mesh.updateMatrixWorld()
      for (const x of [-32.5, 32.5]) {
        for (const z of [-2, 2]) {
          const corner = mesh
            .localToWorld(new THREE.Vector3(x, 1.5, z))
            .project(core.camera)
          expect(Math.max(Math.abs(corner.x), Math.abs(corner.y))).toBeLessThan(
            0.9,
          )
        }
      }
    }
    disposeScene(core)
  })
})

describe('对象图释放', () => {
  it('逐个调到几何、材质与贴图，并清空子节点', () => {
    const root = new THREE.Group()
    const mesh = texturedMesh()
    root.add(mesh)
    const material = mesh.material as THREE.MeshStandardMaterial
    const geometryDispose = vi.spyOn(mesh.geometry, 'dispose')
    const materialDispose = vi.spyOn(material, 'dispose')
    const textureDispose = vi.spyOn(material.map as THREE.Texture, 'dispose')

    disposeSceneGraph(root)

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
    expect(textureDispose).toHaveBeenCalledTimes(1)
    expect(root.children).toHaveLength(0)
  })

  it('多个网格共用同一份几何与材质时各只释放一次', () => {
    const root = new THREE.Group()
    const geometry = new THREE.BoxGeometry(1, 1, 1)
    const material = new THREE.MeshBasicMaterial()
    root.add(new THREE.Mesh(geometry, material))
    root.add(new THREE.Mesh(geometry, material))
    const geometryDispose = vi.spyOn(geometry, 'dispose')
    const materialDispose = vi.spyOn(material, 'dispose')

    disposeSceneGraph(root)

    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
  })

  it('材质数组的每一项都释放到', () => {
    const root = new THREE.Group()
    const first = new THREE.MeshBasicMaterial()
    const second = new THREE.MeshBasicMaterial()
    root.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), [first, second]))
    const firstDispose = vi.spyOn(first, 'dispose')
    const secondDispose = vi.spyOn(second, 'dispose')

    disposeSceneGraph(root)

    expect(firstDispose).toHaveBeenCalledTimes(1)
    expect(secondDispose).toHaveBeenCalledTimes(1)
  })

  it('线段类对象的几何也释放到', () => {
    const root = new THREE.Group()
    const grid = new THREE.GridHelper(4, 4)
    root.add(grid)
    const geometryDispose = vi.spyOn(grid.geometry, 'dispose')

    disposeSceneGraph(root)

    expect(geometryDispose).toHaveBeenCalledTimes(1)
  })
})

describe('卸载收口', () => {
  it('控制器、灯光、贴图、模型资源与渲染上下文一并释放', () => {
    const { core, renderer } = mount()
    const mesh = texturedMesh()
    core.modelRoot.add(mesh)
    const environment = new THREE.Texture()
    core.scene.environment = environment
    const light = core.scene.getObjectByName('twin-lighting')?.children[0]
    const controlsDispose = vi.spyOn(core.controls, 'dispose')
    const lightDispose = vi.spyOn(light as THREE.Light, 'dispose')
    const environmentDispose = vi.spyOn(environment, 'dispose')
    const geometryDispose = vi.spyOn(mesh.geometry, 'dispose')

    disposeScene(core)

    expect(controlsDispose).toHaveBeenCalledTimes(1)
    expect(lightDispose).toHaveBeenCalledTimes(1)
    expect(environmentDispose).toHaveBeenCalledTimes(1)
    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(core.scene.environment).toBeNull()
    expect(renderer.disposeCount).toBe(1)
    expect(renderer.forceContextLossCount).toBe(1)
  })

  it('两层画布都从宿主摘走', () => {
    const { core } = mount()

    disposeScene(core)

    expect(container.children).toHaveLength(0)
  })

  it('背景是贴图时一并释放', () => {
    const { core } = mount()
    const background = new THREE.Texture()
    core.scene.background = background
    const backgroundDispose = vi.spyOn(background, 'dispose')

    disposeScene(core)

    expect(backgroundDispose).toHaveBeenCalledTimes(1)
    expect(core.scene.background).toBeNull()
  })

  it('背景是纯色时不当成贴图去释放', () => {
    const { core } = mount()
    core.scene.background = new THREE.Color('#112233')

    disposeScene(core)

    expect(core.scene.background).toBeNull()
  })
})

describe('位姿也要重算剪裁面', () => {
  function coreOf() {
    const container = document.createElement('div')
    document.body.append(container)
    return createSceneCore({ container, renderer: createHeadlessRenderer() })
  }

  const POSE = {
    position: [30, 30, 30] as [number, number, number],
    target: [0, 0, 0] as [number, number, number],
    fov: 45,
  }

  // ⚠ 这条守的是一次真实的回归：`frameBox` 会重算剪裁面而这条路不算，
  // 相机于是停在初始的 0.01/5000 上——大模型上星空整片被远剪裁面裁掉，
  // 画面突然变成纯色底，而没有任何一处报错
  it('远剪裁面罩得住星空那层壳', () => {
    const core = coreOf()

    // 星空壳是模型对角线的 6 倍：对角线 1000 时它在 6000 外
    applyCameraPose(core, POSE, 1000)

    expect(core.camera.far).toBeGreaterThan(6000)
  })

  it('近剪裁面跟着取景距离收紧，不留死板的 0.01', () => {
    const core = coreOf()

    applyCameraPose(core, POSE, 1000)

    expect(core.camera.near).toBeGreaterThan(0.01)
  })

  it('不给体量时只按取景距离算，小模型上不浪费深度精度', () => {
    const core = coreOf()

    applyCameraPose(core, POSE)

    // 机位到注视点约 52，far 取它的二十倍
    expect(core.camera.far).toBeCloseTo(52 * 20, -2)
  })

  it('机位与注视点重合时不产出 0 或 NaN 的剪裁面', () => {
    const core = coreOf()

    applyCameraPose(core, { ...POSE, position: [0, 0, 0] })

    expect(core.camera.near).toBeGreaterThan(0)
    expect(core.camera.far).toBeGreaterThan(core.camera.near)
  })

  it('自动取景那条路同样罩得住星空', () => {
    const core = coreOf()
    const big = new THREE.Mesh(
      new THREE.BoxGeometry(600, 600, 600),
      new THREE.MeshBasicMaterial(),
    )

    frameObject(core, big)

    // 对角线约 1039，星空壳在 6235 外
    expect(core.camera.far).toBeGreaterThan(6235)
  })
})

describe('effectivePixelRatio 与 4K 缩放清晰度', () => {
  it('1080p 画布放大至 4K 视口时提升有效像素比并钳制上限，等比或缩小时保持基线', () => {
    const base = clampPixelRatio()
    expect(effectivePixelRatio(null)).toBe(base)

    const el = document.createElement('div')
    Object.defineProperty(el, 'clientWidth', {
      value: 1920,
      configurable: true,
    })
    el.getBoundingClientRect = () => ({ width: 3840, height: 2160 }) as DOMRect
    expect(effectivePixelRatio(el)).toBe(Math.min(2.5, base * 2))

    el.getBoundingClientRect = () => ({ width: 1280, height: 720 }) as DOMRect
    expect(effectivePixelRatio(el)).toBe(base)

    const { core, renderer } = mount()
    const spy = vi.spyOn(renderer, 'setPixelRatio')
    resizeScene(core, 1920, 1080, 2)
    expect(spy).toHaveBeenCalledWith(2)
    disposeScene(core)
  })
})
