/**
 * @fileoverview WebGL 画布的快照登记处：DOM 截图方按根元素找到活着的场景，
 * 让每个场景当场出一张能被 `toDataURL` 读走的 2D 替身。
 * `withGlSubstitutes` 是截图方的统一入口——截图期间用替身顶掉 WebGL canvas，
 * 截完恢复；助手截图与保存缩略图共用这一份。
 */
import type { Camera, Object3D } from 'three'

/**
 * 快照要用的那一小截内核形状。`SceneCore` 结构兼容它。
 * ⚠ 不 import sceneCore 的类型：sceneCore 在建内核时要 import 本模块登记，
 * 反向哪怕只有类型也会被依赖图闸判成环。
 */
export interface SnapshotableCore {
  readonly prepareSnapshot?: () => void
  readonly scene: Object3D
  readonly camera: Camera
  readonly renderer: {
    readonly domElement: HTMLCanvasElement
    render(scene: Object3D, camera: Camera): void
  }
}

/** 一处可快照的 WebGL 画布。 */
export interface GlSnapshotSource {
  /** 被替身顶掉的那张 WebGL canvas；截图方按「在不在截图根下」筛它。 */
  host: HTMLElement
  /** 当场出一张同尺寸的 2D 快照；出不来（上下文丢了 / 被污染）给 null。 */
  snapshot: () => HTMLCanvasElement | null
}

const sources = new Set<GlSnapshotSource>()

/**
 * 登记一处快照源。
 * @param source 要登记的画布与快照函数
 * @returns 注销函数；场景销毁时必须调，否则截图方会去碰一张已经没了的画布
 */
export function registerGlSnapshot(source: GlSnapshotSource): () => void {
  sources.add(source)
  return () => {
    sources.delete(source)
  }
}

/**
 * root 下面登记过的全部快照源。
 * @param root 截图的根元素
 */
export function glSnapshotsWithin(
  root: HTMLElement,
): readonly GlSnapshotSource[] {
  return [...sources].filter((one) => root.contains(one.host))
}

/** 一处已插进 DOM 的替身，恢复时要还的三样。 */
interface PlacedSubstitute {
  host: HTMLElement
  substitute: HTMLCanvasElement
  /** host 原来的内联 visibility；恢复时原样放回。 */
  visibility: string
  users: number
}

const activeSubstitutes = new WeakMap<HTMLElement, PlacedSubstitute>()

function acquire(source: GlSnapshotSource): PlacedSubstitute | null {
  const active = activeSubstitutes.get(source.host)
  if (active !== undefined) {
    active.users++
    return active
  }
  const parent = source.host.parentElement
  if (parent === null) return null
  const substitute = source.snapshot()
  if (substitute === null) return null
  substitute.style.cssText = source.host.style.cssText
  parent.insertBefore(substitute, source.host.nextSibling)
  const one = {
    host: source.host,
    substitute,
    visibility: source.host.style.visibility,
    users: 1,
  }
  activeSubstitutes.set(source.host, one)
  source.host.style.visibility = 'hidden'
  return one
}

/**
 * 对 root 下每处登记过的 WebGL 画布取快照并插替身，跑完 run 再恢复原状。
 * 替身照抄 WebGL canvas 的内联样式（它们是 absolute + inset:0 铺满宿主），
 * 插成相邻兄弟；原 canvas 只临时隐藏，不动它的位置与内容。
 * 某一处快照失败（上下文丢了 / 被污染）就让那一块保持原状，不让整张截图失败。
 * @param root 截图的根元素
 * @param run 在替身就位期间要跑的截图动作
 */
export async function withGlSubstitutes<T>(
  root: HTMLElement,
  run: (copies: readonly HTMLCanvasElement[]) => Promise<T>,
): Promise<T> {
  const placed: PlacedSubstitute[] = []
  try {
    for (const source of glSnapshotsWithin(root)) {
      const one = acquire(source)
      if (one !== null) placed.push(one)
    }
    return await run(placed.map((one) => one.substitute))
  } finally {
    for (const one of placed) {
      if (--one.users > 0) continue
      activeSubstitutes.delete(one.host)
      one.substitute.remove()
      one.host.style.visibility = one.visibility
    }
  }
}

/**
 * 给一套场景内核出一张 2D 快照。
 * ⚠ 必须先画一帧再取：渲染器没开 `preserveDrawingBuffer`（那是拿每帧性能换
 * 一次截图，不换），WebGL 的后备缓冲在下一帧就被清了（同 `saveScreenshot`）。
 * 任何一步失败都给 null——截图里这一块宁可空白，也不能让整张截图失败。
 * @param core 场景内核
 */
export function snapshotSceneCore(
  core: SnapshotableCore,
): HTMLCanvasElement | null {
  const gl = core.renderer.domElement
  try {
    if (core.prepareSnapshot) core.prepareSnapshot()
    else core.renderer.render(core.scene, core.camera)
    if (gl.width === 0 || gl.height === 0) return null
    const copy = document.createElement('canvas')
    copy.width = gl.width
    copy.height = gl.height
    const context = copy.getContext('2d')
    if (context === null) return null
    context.drawImage(gl, 0, 0)
    return copy
  } catch {
    return null
  }
}

/** 快照导出选项（默认 640×360 16:9 WebP）。 */
export interface SnapshotDataUrlOptions {
  readonly width?: number
  readonly height?: number
  readonly mimeType?: 'image/webp' | 'image/png'
  readonly quality?: number
}

const DEFAULT_SNAPSHOT_WIDTH = 640
const DEFAULT_SNAPSHOT_HEIGHT = 360
const DEFAULT_SNAPSHOT_QUALITY = 0.86
const MAX_SNAPSHOT_DATA_URL_BYTES = 700 * 1024
const SNAPSHOT_QUALITY_STEPS = [0.72, 0.56, 0.4] as const
const SNAPSHOT_DIMENSION_SCALES = [1, 0.75, 0.5, 0.375] as const

function resolvePositiveInt(
  value: number | undefined,
  fallback: number,
): number {
  return value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.round(value)
    : fallback
}

function resolveSnapshotQuality(value: number | undefined): number {
  return value !== undefined &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 1
    ? value
    : DEFAULT_SNAPSHOT_QUALITY
}

function isAcceptedSnapshotDataUrl(url: string): boolean {
  return (
    (url.startsWith('data:image/webp;base64,') ||
      url.startsWith('data:image/png;base64,')) &&
    url.length < MAX_SNAPSHOT_DATA_URL_BYTES
  )
}

function renderCoverCanvas(
  source: HTMLCanvasElement,
  width: number,
  height: number,
): HTMLCanvasElement | null {
  const sw = source.width
  const sh = source.height
  if (sw <= 0 || sh <= 0 || width <= 0 || height <= 0) return null
  try {
    const out = document.createElement('canvas')
    out.width = width
    out.height = height
    const ctx = out.getContext('2d')
    if (ctx === null) return null
    const srcAspect = sw / sh
    const dstAspect = width / height
    let sx = 0
    let sy = 0
    let sWidth = sw
    let sHeight = sh
    if (srcAspect > dstAspect) {
      sWidth = sh * dstAspect
      sx = (sw - sWidth) * 0.5
    } else if (srcAspect < dstAspect) {
      sHeight = sw / dstAspect
      sy = (sh - sHeight) * 0.5
    }
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, sx, sy, sWidth, sHeight, 0, 0, width, height)
    return out
  } catch {
    return null
  }
}

function encodeSnapshotCanvas(
  canvas: HTMLCanvasElement,
  mimeType: 'image/webp' | 'image/png',
  initialQuality: number,
): string | null {
  if (mimeType === 'image/webp') {
    const qualities = [
      initialQuality,
      ...SNAPSHOT_QUALITY_STEPS.filter((q) => q < initialQuality),
    ]
    let webpUnsupported = false
    for (const q of qualities) {
      try {
        const url = canvas.toDataURL('image/webp', q)
        if (isAcceptedSnapshotDataUrl(url)) return url
        if (url.startsWith('data:image/png;base64,')) {
          return null
        }
        if (!url.startsWith('data:image/webp;base64,')) {
          webpUnsupported = true
          break
        }
      } catch {
        webpUnsupported = true
        break
      }
    }
    if (!webpUnsupported) return null
  }
  try {
    const pngUrl = canvas.toDataURL('image/png')
    return isAcceptedSnapshotDataUrl(pngUrl) ? pngUrl : null
  } catch {
    return null
  }
}

/**
 * 截取场景内核画面并按 16:9 cover 裁剪缩放为体积受控的 data URL（严格小于 700 KiB）。
 * @param core 场景内核
 * @param options 输出尺寸、格式与压缩质量选项
 */
export function captureSnapshotDataUrl(
  core: SnapshotableCore,
  options?: SnapshotDataUrlOptions,
): string | null {
  const source = snapshotSceneCore(core)
  if (source === null || source.width <= 0 || source.height <= 0) return null
  const targetWidth = resolvePositiveInt(options?.width, DEFAULT_SNAPSHOT_WIDTH)
  const targetHeight = resolvePositiveInt(
    options?.height,
    DEFAULT_SNAPSHOT_HEIGHT,
  )
  const mimeType =
    options?.mimeType === 'image/png' ? 'image/png' : 'image/webp'
  const quality = resolveSnapshotQuality(options?.quality)

  for (const dimScale of SNAPSHOT_DIMENSION_SCALES) {
    const width = Math.max(1, Math.round(targetWidth * dimScale))
    const height = Math.max(1, Math.round(targetHeight * dimScale))
    const canvas = renderCoverCanvas(source, width, height)
    if (canvas === null) return null
    const encoded = encodeSnapshotCanvas(canvas, mimeType, quality)
    if (encoded !== null) return encoded
  }
  return null
}

const coreUnregisters = new WeakMap<SnapshotableCore, () => void>()

/**
 * 把一套场景内核登记成快照源。`createSceneCore` 建好即调——每个场景内核
 * 天然可截图，不需要各个宿主组件自己记着登记。重复登记同一内核给回同一个
 * 注销函数，不会出双份。
 * @param core 场景内核
 * @returns 注销函数；`disposeScene` 会按 core 注销，通常不用自己攥着
 */
export function registerCoreSnapshot(core: SnapshotableCore): () => void {
  const existing = coreUnregisters.get(core)
  if (existing !== undefined) return existing
  const unregister = registerGlSnapshot({
    host: core.renderer.domElement,
    snapshot: () => snapshotSceneCore(core),
  })
  coreUnregisters.set(core, unregister)
  return unregister
}

/**
 * 按场景内核注销快照源；没登记过就什么都不做。
 * @param core 场景内核
 */
export function unregisterCoreSnapshot(core: SnapshotableCore): void {
  coreUnregisters.get(core)?.()
  coreUnregisters.delete(core)
}

/** 只给测试用：清空登记表。 */
export function __resetGlSnapshots(): void {
  sources.clear()
}
