/** @fileoverview 场景内核的画布挂载、渲染尺寸、取景剪裁面、像素比与资源销毁契约测试。 */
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

/** 创建并挂载带无头渲染器的测试场景内核。 */
function mount(): { core: SceneCore; renderer: HeadlessRenderer } {
  const renderer = createHeadlessRenderer()
  return { core: createSceneCore({ container, renderer }), renderer }
}

/** 创建带贴图材质的立方体网格。 */
function texturedMesh(): THREE.Mesh {
  const material = new THREE.MeshStandardMaterial()
  material.map = new THREE.Texture()
  return new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), material)
}

/** 验证各渲染层在宿主容器内的叠放顺序。 */
describe('三层画布的挂载位置', () => {
  /** 验证各画布层位于宿主已有覆盖控件之前。 */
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

  /** 验证信息牌合成层、空间层、场景画布与标签层的相对顺序。 */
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

/** 验证渲染器创建与像素比夹取行为。 */
describe('渲染器工厂', () => {
  /** 验证无图形上下文环境时返回空值而不抛出异常。 */
  it('环境没有 WebGL 时返回 null 而不是抛错', () => {
    expect(createWebGLRenderer()).toBeNull()
  })

  /** 验证设备像素比按默认或指定上限夹取。 */
  it('像素比按上限夹取', () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(3)

    expect(clampPixelRatio()).toBe(2)
    expect(clampPixelRatio(1)).toBe(1)
  })

  /** 验证设备像素比无效时回退为基线值 1。 */
  it('像素比拿不到时按 1 算', () => {
    vi.spyOn(window, 'devicePixelRatio', 'get').mockReturnValue(0)

    expect(clampPixelRatio()).toBe(1)
  })
})

/** 验证场景默认色彩、环境光、画布挂载与控制器绑定。 */
describe('场景装配', () => {
  /** 验证渲染器默认采用 AgX 色调映射与曝光值 1。 */
  it('模型使用 AgX 色彩变换和线性曝光 1', () => {
    const { core, renderer } = mount()
    expect(Reflect.get(renderer, 'toneMapping')).toBe(THREE.AgXToneMapping)
    expect(Reflect.get(renderer, 'toneMappingExposure')).toBe(1)
    disposeScene(core)
  })

  /** 验证环境贴图加载成功后启用反射并隐藏额外补光组。 */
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

  /** 验证渲染画布与标签层均挂载到宿主且标签层透传指针事件。 */
  it('两层画布都挂进宿主，标签层不吃指针事件', () => {
    const { core } = mount()

    expect(core.renderer.domElement.parentElement).toBe(container)
    expect(core.labelRenderer.domElement.parentElement).toBe(container)
    expect(core.renderer.domElement.style.pointerEvents).toBe('auto')
    expect(core.labelRenderer.domElement.style.pointerEvents).toBe('none')
  })

  /** 验证场景包含默认灯光组与模型挂载节点。 */
  it('灯光与模型挂载点都在场景里', () => {
    const { core } = mount()

    expect(core.scene.getObjectByName('twin-lighting')?.children).toHaveLength(
      4,
    )
    expect(core.scene.getObjectByName('twin-model-root')).toBe(core.modelRoot)
  })

  /** 验证轨道控制器绑定渲染画布与场景相机。 */
  it('控制器绑在 canvas 上并跟着相机', () => {
    const { core } = mount()

    expect(core.controls.domElement).toBe(core.renderer.domElement)
    expect(core.controls.object).toBe(core.camera)
  })
})

/** 验证视口尺寸更新与帧渲染调度行为。 */
describe('尺寸与渲染', () => {
  /** 验证尺寸变更时同步更新相机纵横比与各渲染器画布尺寸。 */
  it('按宿主尺寸重算相机纵横比与两层画布', () => {
    const { core, renderer } = mount()

    resizeScene(core, 800, 400)

    expect(core.camera.aspect).toBe(2)
    expect(renderer.sizes.at(-1)).toEqual({ width: 800, height: 400 })
    expect(core.labelRenderer.getSize()).toEqual({ width: 800, height: 400 })
  })

  /** 验证宿主高度为零时纵横比与投影矩阵保持有限值。 */
  it('宿主高度为 0 时按 1 兜底，纵横比不出 Infinity', () => {
    const { core } = mount()

    resizeScene(core, 800, 0)

    expect(core.camera.aspect).toBe(800)
    expect(Number.isFinite(core.camera.projectionMatrix.elements[0])).toBe(true)
  })

  /** 验证渲染单帧时主渲染器与标签渲染器均执行渲染。 */
  it('渲染一帧把同一份场景与相机交给两层渲染器', () => {
    const { core, renderer } = mount()
    const labelRender = vi.spyOn(core.labelRenderer, 'render')

    renderScene(core)

    expect(renderer.renders).toHaveLength(1)
    expect(renderer.renders[0]?.scene).toBe(core.scene)
    expect(renderer.renders[0]?.camera).toBe(core.camera)
    expect(labelRender).toHaveBeenCalledTimes(1)
  })

  /** 验证指定覆盖层根时两个 DOM 渲染器仅渲染该覆盖层根。 */
  it('给了覆盖层根时，两个 CSS 渲染器只走它，不走整个 scene', () => {
    const { core, renderer } = mount()
    const overlay = new THREE.Scene()
    core.scene.add(overlay)
    const labelRender = vi.spyOn(core.labelRenderer, 'render')
    const spatialRender = vi.spyOn(core.spatialRenderer, 'render')

    renderScene(core, overlay)

    expect(labelRender.mock.calls[0]?.[0]).toBe(overlay)
    expect(spatialRender.mock.calls[0]?.[0]).toBe(overlay)
    expect(renderer.renders[0]?.scene).toBe(core.scene)
  })

  /** 验证未指定覆盖层根时 DOM 渲染器回退渲染完整场景。 */
  it('不给覆盖层根时退回整个 scene', () => {
    const { core } = mount()
    const labelRender = vi.spyOn(core.labelRenderer, 'render')

    renderScene(core)

    expect(labelRender.mock.calls[0]?.[0]).toBe(core.scene)
  })
})

/** 验证模型变换、包围盒量测与自动取景行为。 */
describe('模型摆放与取景', () => {
  /** 验证模型缩放、位移及角度制旋转角正确应用至根节点。 */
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

  /** 验证空对象的包围盒对角线长度为零。 */
  it('空对象的包围盒对角线是 0', () => {
    expect(boundingDiagonal(new THREE.Group())).toBe(0)
  })

  /** 验证单位尺寸立方体包围盒对角线计算正确。 */
  it('边长 2 的立方体对角线是 2√3', () => {
    expect(boundingDiagonal(texturedMesh())).toBeCloseTo(3.4641, 3)
  })

  /** 验证水平跨度按世界变换计算且仅包含水平坐标轴。 */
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

  /** 验证无几何对象时水平跨度返回空值。 */
  it('没有几何时水平跨度给 null，不给一个零跨度的盒', () => {
    expect(horizontalSpanOf(new THREE.Group())).toBeNull()
  })

  /** 验证自动取景将相机置于包围球外并调整近远剪裁面。 */
  it('取景把相机拉到包围球之外并收紧剪裁面', () => {
    const { core } = mount()

    frameObject(core, texturedMesh())

    expect(core.camera.position.length()).toBeGreaterThan(Math.sqrt(3))
    expect(core.controls.target.toArray()).toEqual([0, 0, 0])
    expect(core.camera.near).toBeCloseTo(0.01, 6)
    expect(core.camera.far).toBeCloseTo(core.camera.position.length() * 20)
  })

  /**
   * 验证不同视口宽高比下长条形模型完整入画且视口利用率合理。
   * @param aspect 视口宽高比
   */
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

  /** 验证空包围盒不会改变当前相机位置。 */
  it('空包围盒不动相机', () => {
    const { core } = mount()
    const before = core.camera.position.toArray()

    frameObject(core, new THREE.Group())

    expect(core.camera.position.toArray()).toEqual(before)
  })

  /** 验证自动取景跟随视口缩放并在用户接管交互后保持位姿。 */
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

  /** 验证视口尺寸变化不会覆盖已显式应用的相机位姿。 */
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

  /** 验证启用自转时自动取景确保模型旋转一周各角点仍可见。 */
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

/** 验证场景子图递归释放与共享资源去重。 */
describe('对象图释放', () => {
  /** 验证释放对象图时销毁几何、材质与贴图并移除子节点。 */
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

  /** 验证共享几何与材质仅释放一次。 */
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

  /** 验证材质数组中的每个材质均被释放。 */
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

  /** 验证辅助线等线段对象的几何同样被释放。 */
  it('线段类对象的几何也释放到', () => {
    const root = new THREE.Group()
    const grid = new THREE.GridHelper(4, 4)
    root.add(grid)
    const geometryDispose = vi.spyOn(grid.geometry, 'dispose')

    disposeSceneGraph(root)

    expect(geometryDispose).toHaveBeenCalledTimes(1)
  })
})

/** 验证卸载场景时全部渲染资源与容器节点被清理。 */
describe('卸载收口', () => {
  /** 验证销毁场景时释放控制器、灯光、环境贴图、模型资源与渲染上下文。 */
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

  /** 验证销毁场景时移除挂载到宿主的各层画布元素。 */
  it('两层画布都从宿主摘走', () => {
    const { core } = mount()

    disposeScene(core)

    expect(container.children).toHaveLength(0)
  })

  /** 验证贴图型场景背景在销毁时被释放并清空。 */
  it('背景是贴图时一并释放', () => {
    const { core } = mount()
    const background = new THREE.Texture()
    core.scene.background = background
    const backgroundDispose = vi.spyOn(background, 'dispose')

    disposeScene(core)

    expect(backgroundDispose).toHaveBeenCalledTimes(1)
    expect(core.scene.background).toBeNull()
  })

  /** 验证纯色场景背景不会被误按贴图释放。 */
  it('背景是纯色时不当成贴图去释放', () => {
    const { core } = mount()
    core.scene.background = new THREE.Color('#112233')

    disposeScene(core)

    expect(core.scene.background).toBeNull()
  })
})

/** 验证应用相机位姿与自动取景时的近远剪裁面重算行为。 */
describe('位姿也要重算剪裁面', () => {
  /** 创建独立挂载的测试场景内核。 */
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

  /** 验证指定模型体量时远剪裁面完整覆盖远景范围。 */
  it('远剪裁面罩得住星空那层壳', () => {
    const core = coreOf()

    applyCameraPose(core, POSE, 1000)

    expect(core.camera.far).toBeGreaterThan(6000)
  })

  /** 验证近剪裁面随取景距离与模型体量合理收紧。 */
  it('近剪裁面跟着取景距离收紧，不留死板的 0.01', () => {
    const core = coreOf()

    applyCameraPose(core, POSE, 1000)

    expect(core.camera.near).toBeGreaterThan(0.01)
  })

  /** 验证未提供模型体量时按取景距离估算远剪裁面。 */
  it('不给体量时只按取景距离算，小模型上不浪费深度精度', () => {
    const core = coreOf()

    applyCameraPose(core, POSE)

    expect(core.camera.far).toBeCloseTo(52 * 20, -2)
  })

  /** 验证相机与注视点重合时近远剪裁面仍保持有效正区间。 */
  it('机位与注视点重合时不产出 0 或 NaN 的剪裁面', () => {
    const core = coreOf()

    applyCameraPose(core, { ...POSE, position: [0, 0, 0] })

    expect(core.camera.near).toBeGreaterThan(0)
    expect(core.camera.far).toBeGreaterThan(core.camera.near)
  })

  /** 验证大尺寸模型自动取景时远剪裁面同样覆盖远景范围。 */
  it('自动取景那条路同样罩得住星空', () => {
    const core = coreOf()
    const big = new THREE.Mesh(
      new THREE.BoxGeometry(600, 600, 600),
      new THREE.MeshBasicMaterial(),
    )

    frameObject(core, big)

    expect(core.camera.far).toBeGreaterThan(6235)
  })
})

/** 验证高分屏放大视口时的有效像素比计算与更新。 */
describe('effectivePixelRatio 与 4K 缩放清晰度', () => {
  /** 验证视口放大时提升并钳制像素比，等比或缩小时保持基线。 */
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
