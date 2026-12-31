/** @fileoverview WebGL 画布快照登记与替身管理，供页面截图与缩略图导出使用。 */
import type { Camera, Object3D } from 'three'

/** 支持生成画面快照的场景核心结构接口。 */
export interface SnapshotableCore {
  readonly prepareSnapshot?: () => void
  readonly scene: Object3D
  readonly camera: Camera
  readonly renderer: {
    readonly domElement: HTMLCanvasElement
    /**
     * 执行单帧场景渲染。
     * @param scene 待渲染场景对象
     * @param camera 渲染相机
     */
    render(scene: Object3D, camera: Camera): void
  }
}

/** 可注册的 WebGL 快照源接口。 */
export interface GlSnapshotSource {
  /** 对应的原始画布宿主元素。 */
  host: HTMLElement
  /** 生成同尺寸二维快照画布。 */
  snapshot: () => HTMLCanvasElement | null
}

const sources = new Set<GlSnapshotSource>()

/**
 * 登记一处 WebGL 快照源并返回注销函数。
 * @param source 快照源对象
 */
export function registerGlSnapshot(source: GlSnapshotSource): () => void {
  sources.add(source)
  return () => {
    sources.delete(source)
  }
}

/**
 * 查询指定根元素下已登记的全部快照源。
 * @param root 查询根元素
 */
export function glSnapshotsWithin(
  root: HTMLElement,
): readonly GlSnapshotSource[] {
  return [...sources].filter((one) => root.contains(one.host))
}

/** 已挂载到页面的临时快照替身记录。 */
interface PlacedSubstitute {
  host: HTMLElement
  substitute: HTMLCanvasElement
  /** 原画布的内联可见性样式值。 */
  visibility: string
  users: number
}

const activeSubstitutes = new WeakMap<HTMLElement, PlacedSubstitute>()

/**
 * 为指定快照源创建或复用临时二维替身节点。
 * @param source 快照源对象
 */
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
 * 在根元素下临时使用二维快照替身执行异步截图任务并自动恢复。
 * @param root 截图根元素
 * @param run 替身就位期间执行的异步回调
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
 * 为指定场景内核生成二维快照画布。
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

/** 快照 data URL 导出配置选项。 */
export interface SnapshotDataUrlOptions {
  readonly width?: number
  readonly height?: number
  readonly mimeType?: 'image/webp' | 'image/png'
  readonly quality?: number
}

const DEFAULT_SNAPSHOT_WIDTH = 640 // 默认快照输出宽度
const DEFAULT_SNAPSHOT_HEIGHT = 360 // 默认快照输出高度
const DEFAULT_SNAPSHOT_QUALITY = 0.86 // 默认快照压缩质量
const MAX_SNAPSHOT_DATA_URL_BYTES = 700 * 1024 // 快照 data URL 大小上限
const SNAPSHOT_QUALITY_STEPS = [0.72, 0.56, 0.4] as const // 渐进降质档位列表
const SNAPSHOT_DIMENSION_SCALES = [1, 0.75, 0.5, 0.375] as const // 渐进缩放比例档位列表

/**
 * 解析有效的正整数尺寸参数。
 * @param value 输入数值
 * @param fallback 缺省回退值
 */
function resolvePositiveInt(
  value: number | undefined,
  fallback: number,
): number {
  return value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.round(value)
    : fallback
}

/**
 * 解析有效的快照压缩质量参数。
 * @param value 输入质量值
 */
function resolveSnapshotQuality(value: number | undefined): number {
  return value !== undefined &&
    Number.isFinite(value) &&
    value > 0 &&
    value <= 1
    ? value
    : DEFAULT_SNAPSHOT_QUALITY
}

/**
 * 检查快照 data URL 格式与大小是否符合约束。
 * @param url 待校验的 data URL 字符串
 */
function isAcceptedSnapshotDataUrl(url: string): boolean {
  return (
    (url.startsWith('data:image/webp;base64,') ||
      url.startsWith('data:image/png;base64,')) &&
    url.length < MAX_SNAPSHOT_DATA_URL_BYTES
  )
}

/**
 * 将源画布按 cover 模式裁剪缩放绘制到目标尺寸画布。
 * @param source 源画布元素
 * @param width 目标宽度
 * @param height 目标高度
 */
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

/**
 * 将画布编码为体积受控的图片 data URL。
 * @param canvas 待编码画布
 * @param mimeType 期望输出格式
 * @param initialQuality 初始压缩质量
 */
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
 * 截取场景内核画面并导出为体积受控的 data URL。
 * @param core 场景内核
 * @param options 导出尺寸、格式与质量选项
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
 * 为场景内核登记快照源并返回注销函数。
 * @param core 场景内核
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
 * 注销指定场景内核关联的快照源。
 * @param core 场景内核
 */
export function unregisterCoreSnapshot(core: SnapshotableCore): void {
  coreUnregisters.get(core)?.()
  coreUnregisters.delete(core)
}

/** 清空已登记的全部快照源（仅用于测试）。 */
export function __resetGlSnapshots(): void {
  sources.clear()
}
