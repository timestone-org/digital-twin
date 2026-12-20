/** @fileoverview 场景环境光资源加载、输出色彩配置与异步生命周期管理。 */
import * as THREE from 'three'
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js'

/** 异步加载环境光贴图的函数签名。 */
export type EnvironmentLoader = (signal: AbortSignal) => Promise<THREE.Texture>

const ENVIRONMENT_TIMEOUT_MS = 15_000 // 环境贴图下载超时毫秒数

/** 解析后的环境贴图像素数据。 */
type DecodedEnvironment = ReturnType<EXRLoader['parse']>

let decoded: Promise<DecodedEnvironment> | null = null

/** 下载并解析共享环境贴图。 */
async function fetchAndDecode(): Promise<DecodedEnvironment> {
  const response = await fetch(
    new URL('./assets/forest.exr', import.meta.url),
    { signal: AbortSignal.timeout(ENVIRONMENT_TIMEOUT_MS) },
  )
  if (!response.ok) throw new Error('环境光资源加载失败')
  return new EXRLoader().parse(await response.arrayBuffer())
}

/** 获取共享的环境贴图解码结果。 */
function decodedEnvironment(): Promise<DecodedEnvironment> {
  decoded ??= fetchAndDecode().catch((error: unknown) => {
    decoded = null
    throw error
  })
  return decoded
}

/** 构造环境光加载取消异常。 */
function abortError(): DOMException {
  return new DOMException('环境光加载已取消', 'AbortError')
}

/**
 * 等待异步结果并在取消信号触发时提前中止。
 * @param promise 待等待的异步任务
 * @param signal 调用方取消信号
 */
function unlessAborted<T>(
  promise: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError())
  return new Promise<T>((resolve, reject) => {
    /** 响应取消信号并拒绝等待中的任务。 */
    const onAbort = (): void => reject(abortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      },
    )
  })
}

/**
 * 加载环境贴图并生成供调用方独立持有的纹理实例。
 * @param signal 取消加载信号
 */
export const loadStudioEnvironment: EnvironmentLoader = async (signal) => {
  const parsed = await unlessAborted(decodedEnvironment(), signal)
  const texture = new THREE.DataTexture(
    parsed.data,
    parsed.width,
    parsed.height,
    parsed.format,
    parsed.type,
  )
  texture.colorSpace = THREE.LinearSRGBColorSpace
  texture.minFilter = THREE.LinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.flipY = false
  texture.needsUpdate = true
  return texture
}

/** 重置共享环境贴图缓存，仅用于测试隔离。 */
export function __resetStudioEnvironment(): void {
  decoded = null
}

/**
 * 配置渲染器的色调映射与输出色彩空间。
 * @param renderer 目标渲染器配置对象
 */
export function configureStudioColor(renderer: {
  toneMapping: THREE.ToneMapping
  toneMappingExposure: number
  outputColorSpace: string
}): void {
  renderer.toneMapping = THREE.AgXToneMapping
  renderer.toneMappingExposure = 1
  renderer.outputColorSpace = THREE.SRGBColorSpace
}

/**
 * 为场景异步挂载环境光并在就绪后切换备用灯光，返回取消函数。
 * @param scene 目标场景
 * @param fallback 备用灯光组
 * @param load 环境贴图加载函数
 */
export function attachStudioEnvironment(
  scene: THREE.Scene,
  fallback: THREE.Group,
  load: EnvironmentLoader,
): () => void {
  const controller = new AbortController()
  scene.userData['environmentStatus'] = 'loading'
  void load(controller.signal)
    .then((texture) => {
      if (controller.signal.aborted) {
        texture.dispose()
        return
      }
      texture.mapping = THREE.EquirectangularReflectionMapping
      scene.environment = texture
      scene.environmentIntensity = 1
      fallback.visible = false
      scene.userData['environmentStatus'] = 'ready'
    })
    .catch(() => {
      if (!controller.signal.aborted)
        scene.userData['environmentStatus'] = 'fallback'
    })
  return () => controller.abort()
}
