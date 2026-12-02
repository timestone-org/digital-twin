/**
 * @fileoverview 场景工具里直接操作 three 的那几支：并包围盒、取图、套剖切面。
 * 与 `useSceneTools` 分开放——那边只管状态与响应，这里只管对场景做什么。
 */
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

/** 按当前测点绘制端点与连线，返回本轮测量图形的释放动作。 */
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

/** 把一组节点名并成一个包围盒；一个都找不到时给 null。 */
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

/** 导出当前画面。 */
export async function saveScreenshot(
  core: SceneCore | null,
  title: string,
): Promise<void> {
  const stage = core?.renderer.domElement.parentElement
  if (core === null || stage == null) throw new Error('场景还没有准备好')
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

/** 按当前轴与位置重算剖切面并套到渲染器。 */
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
