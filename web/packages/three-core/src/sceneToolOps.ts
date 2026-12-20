/** @fileoverview 场景工具中的测量绘制、包围盒计算、截图导出与剖切面应用。 */
import {
  clipPlaneFor,
  screenshotFileName,
  screenshotStamp,
  type TwinClipAxis,
  type Vec3,
} from '@dt/twin-config'
import * as THREE from 'three'

import type { NodeIndex } from './nodeIndex'
import { sceneExporter } from './host'
import { disposeSceneGraph, type SceneCore } from './sceneCore'
import { ACCENT_COLOR_TOKEN, resolveColorSpec } from './themeColor'

/**
 * 绘制测量端点与连线并返回清理回调。
 * @param core 场景核心
 * @param element 用于解析主题色的宿主元素
 * @param points 测量点坐标列表
 */
export function drawMeasurement(
  core: SceneCore,
  element: HTMLElement | null,
  points: readonly Vec3[],
): () => void {
  const group = new THREE.Group()
  const geometry = new THREE.BufferGeometry().setFromPoints(
    points.map((point) => new THREE.Vector3(...point)),
  )
  const style = {
    color: resolveColorSpec(ACCENT_COLOR_TOKEN, element) ?? new THREE.Color(),
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
    transparent: true,
  }
  const markers = new THREE.Points(
    geometry,
    new THREE.PointsMaterial({
      ...style,
      size: 8,
      sizeAttenuation: false,
    }),
  )
  markers.name = 'twin-measure-points'
  group.add(markers)
  if (points.length > 1) {
    const line = new THREE.Line(geometry, new THREE.LineBasicMaterial(style))
    line.name = 'twin-measure-line'
    group.add(line)
  }
  core.scene.add(group)
  return () => {
    if (group.parent === null) return
    group.removeFromParent()
    disposeSceneGraph(group)
  }
}

/**
 * 计算指定名称节点集合的合并包围盒。
 * @param index 节点名称索引
 * @param names 目标节点名称列表
 */
export function boxOfNames(
  index: NodeIndex,
  names: readonly string[],
): THREE.Box3 | null {
  const box = new THREE.Box3()
  let found = false
  for (const name of names) {
    for (const object of index.byName.get(name) ?? []) {
      box.expandByObject(object)
      found = true
    }
  }
  return found ? box : null
}

/**
 * 导出当前场景画面为图片文件。
 * @param core 场景核心
 * @param title 截图文件标题
 */
export async function saveScreenshot(
  core: SceneCore | null,
  title: string,
): Promise<void> {
  const stage = core?.renderer.domElement.parentElement
  if (core === null || stage == null) throw new Error('场景尚未就绪')
  const link = document.createElement('a')
  link.download = screenshotFileName(
    title,
    screenshotStamp(new Date().toISOString()),
  )
  const exporter = sceneExporter()
  if (exporter === undefined) {
    core.renderer.render(core.scene, core.camera)
    const png = core.renderer.domElement.toDataURL('image/png')
    if (!png.startsWith('data:image/png')) throw new Error('浏览器未能生成 PNG')
    link.href = png
    link.click()
    return
  }
  const blob = await exporter(stage, [
    core.panelCompositor.element,
    core.spatialRenderer.domElement,
    core.renderer.domElement,
    core.labelRenderer.domElement,
  ])
  if (!stage.isConnected) return
  const url = URL.createObjectURL(blob)
  try {
    link.href = url
    link.click()
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 0)
  }
}

/**
 * 按指定轴向与比例应用场景剖切面。
 * @param core 场景核心
 * @param axis 剖切轴向
 * @param ratio 剖切位置比例
 */
export function applyClipping(
  core: SceneCore | null,
  axis: TwinClipAxis,
  ratio: number,
): void {
  if (core === null) return
  const box = new THREE.Box3().setFromObject(core.modelRoot)
  const along = axis === 'none' ? 'x' : axis
  const lo = box.isEmpty() ? Number.NaN : box.min[along]
  const hi = box.isEmpty() ? Number.NaN : box.max[along]
  const plane = clipPlaneFor(axis, ratio, lo, hi)
  core.renderer.clippingPlanes =
    plane === null
      ? []
      : [new THREE.Plane(new THREE.Vector3(...plane.normal), plane.constant)]
}
