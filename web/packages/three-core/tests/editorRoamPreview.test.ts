/** @fileoverview 编辑视口漫游预览的手动触发、交互中断、相机落位与不自动播放契约。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { flushPromises } from '@vue/test-utils'
import * as THREE from 'three'
import { afterEach, describe, expect, it, vi, type Mock } from 'vitest'

import { EditorScene, type EditorSceneCallbacks } from '../src/editorScene'
import type { GltfSource } from '../src/modelLoader'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'

const ASSET = 'asset:0192f0aa-0000-7000-8000-000000000001' // 测试用模型资源标识

/** 编辑器漫游预览测试夹具。 */
interface Harness {
  container: HTMLDivElement
  viewport: HTMLCanvasElement
  scene: EditorScene
  roamPreview: Mock<EditorSceneCallbacks['roamPreview']>
}

const mounted: Harness[] = []

/**
 * 构造编辑器场景测试回调集合。
 * @param roamPreview 漫游预览状态回调替身
 */
function callbacks(
  roamPreview: EditorSceneCallbacks['roamPreview'],
): EditorSceneCallbacks {
  return {
    select: vi.fn(),
    pickNode: vi.fn(),
    pickPosition: vi.fn(),
    modelNodes: vi.fn(),
    cameraChange: vi.fn(),
    frameOrigin: vi.fn(),
    status: vi.fn(),
    roamPreview,
    entityTransform: vi.fn(),
    entityTransformEnd: vi.fn(),
    marqueeNodes: vi.fn(),
  }
}

/**
 * 构造含漫游配置的归一化场景配置。
 * @param roamTour 漫游配置覆写项
 */
function twinConfig(roamTour: Record<string, unknown>): TwinConfig {
  return normalizeTwinConfig({
    model: { asset: ASSET },
    cameras: [
      { id: 'c1', position: [10, 0, 0], target: [0, 0, 0], fov: 40 },
      { id: 'c2', position: [0, 0, 10], target: [0, 0, 0], fov: 40 },
    ],
    roamTour: { items: ['c1', 'c2'], segmentMs: 1000, ...roamTour },
  })
}

/** 构造最小可用的模型加载数据源替身。 */
function fakeSource(): GltfSource {
  const root = new THREE.Group()
  root.add(new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2)))
  return { loadAsync: () => Promise.resolve({ scene: root }) }
}

/**
 * 挂载并初始化编辑场景测试夹具。
 * @param roamTour 漫游配置覆写项
 */
async function ready(roamTour: Record<string, unknown> = {}): Promise<Harness> {
  const container = document.createElement('div')
  document.body.append(container)
  const roamPreview = vi.fn<EditorSceneCallbacks['roamPreview']>()
  const renderer = createHeadlessRenderer()
  const scene = new EditorScene({
    container,
    config: twinConfig(roamTour),
    on: callbacks(roamPreview),
    createRenderer: () => renderer,
    gltfSource: fakeSource(),
  })
  const harness: Harness = {
    container,
    viewport: renderer.domElement,
    scene,
    roamPreview,
  }
  mounted.push(harness)
  await flushPromises()
  return harness
}

/** 等待下一渲染帧完成。 */
function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => resolve())
  })
}

afterEach(() => {
  for (const harness of mounted.splice(0)) {
    harness.scene.dispose()
    harness.container.remove()
  }
  vi.restoreAllMocks()
})

/** 验证编辑态不会自动启动漫游播放。 */
describe('编辑态不自动开播', () => {
  /** 验证启用 autoplay 时编辑视口仍不会自行开始漫游。 */
  it('autoplay 开着也不会自己飞', async () => {
    const harness = await ready({ enabled: true, autoplay: true })
    await nextFrame()
    await nextFrame()

    expect(harness.roamPreview).not.toHaveBeenCalled()
  })
})

/** 验证编辑态漫游预览的启停与相机位姿驱动行为。 */
describe('预览这条轨迹', () => {
  /** 验证轨迹有效时启动预览返回 true 并上报播放状态。 */
  it('开得起来时回 true 并报出开播', async () => {
    const harness = await ready({ enabled: true })

    expect(harness.scene.playRoamPreview()).toBe(true)
    expect(harness.roamPreview).toHaveBeenCalledWith(true)
  })

  /** 验证轨迹站点不足时启动预览返回 false 且不上报开播。 */
  it('轨迹不成立时回 false，也不报开播', async () => {
    const harness = await ready({ enabled: true, items: ['c1'] })

    expect(harness.scene.playRoamPreview()).toBe(false)
    expect(harness.roamPreview).not.toHaveBeenCalled()
  })

  /** 验证未启用运行态漫游开关时仍可预览已配置的轨迹。 */
  it('没启用漫游也能预览：预览的是配好的轨迹，不是运行态开关', async () => {
    const harness = await ready({ enabled: false })

    expect(harness.scene.playRoamPreview()).toBe(true)
  })

  /** 验证停止预览上报停播且重复停止不重复上报。 */
  it('停下预览会报出停播，再停一次不重复报', async () => {
    const harness = await ready({ enabled: true })
    harness.scene.playRoamPreview()

    harness.scene.stopRoamPreview()
    harness.scene.stopRoamPreview()

    expect(harness.roamPreview).toHaveBeenCalledTimes(2)
    expect(harness.roamPreview).toHaveBeenLastCalledWith(false)
  })

  /** 验证用户按下视口时立即停止漫游预览。 */
  it('用户一按下视口就停', async () => {
    const harness = await ready({ enabled: true })
    harness.scene.playRoamPreview()

    harness.viewport.dispatchEvent(
      new PointerEvent('pointerdown', { button: 0 }),
    )

    expect(harness.roamPreview).toHaveBeenLastCalledWith(false)
  })

  /** 验证漫游预览会将时间线计算的位姿应用到相机。 */
  it('预览会把时间线算出的位姿落到相机上', async () => {
    const harness = await ready({ enabled: true, segmentMs: 0, pauseMs: 5000 })
    harness.scene.playRoamPreview()
    await nextFrame()
    await nextFrame()

    const pose = harness.scene.snapshot()
    expect(pose.position[2]).toBeCloseTo(10, 6)
  })
})
