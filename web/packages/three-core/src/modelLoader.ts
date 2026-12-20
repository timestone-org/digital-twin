/** @fileoverview glTF/GLB 模型下载、解码与解析工具，支持进度上报与取消后资源释放。 */
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { LoaderUtils } from 'three'
import type * as THREE from 'three'

import { disposeSceneGraph } from './sceneCore'
import { resolveDracoDecoderPath } from './host'

let shared: DRACOLoader | null = null

/** 获取全局复用的 Draco 解码器实例。 */
function dracoLoader(): DRACOLoader {
  if (shared === null) {
    shared = new DRACOLoader().setDecoderPath(resolveDracoDecoderPath())
  }
  return shared
}

/** 释放复用的 glTF 解码器资源。 */
export function disposeGltfDecoders(): void {
  shared?.dispose()
  shared = null
}

/** 模型装载源接口，用于加载并解析指定地址的模型资源。 */
export interface GltfSource {
  /**
   * 异步加载并解析模型资源。
   * @param url 模型资源地址
   * @param onProgress 下载进度回调
   * @param signal 取消信号
   */
  loadAsync(
    url: string,
    onProgress?: (event: ProgressEvent) => void,
    signal?: AbortSignal,
  ): Promise<{ scene: THREE.Object3D; animations?: THREE.AnimationClip[] }>
}

/** 模型装载结果，包含场景根对象与内置动画剪辑。 */
export interface TwinModelAsset {
  /** 模型场景根对象。 */
  root: THREE.Object3D
  /** 模型自带的动画剪辑列表。 */
  clips: readonly THREE.AnimationClip[]
}

/** 模型装载调用选项。 */
export interface TwinModelLoadOptions {
  /** 下载进度回调，参数为已下载字节数与总字节数。 */
  onProgress?: (loaded: number, total: number) => void
  /** 用于中断装载任务的取消信号。 */
  signal?: AbortSignal
}

/** 创建支持 Draco 解码的默认 glTF 装载源。 */
export function createGltfSource(): GltfSource {
  const loader = new GLTFLoader().setDRACOLoader(dracoLoader())
  return {
    loadAsync: async (url, onProgress, signal) => {
      const buffer = await downloadModel(url, onProgress, signal)
      return loader.parseAsync(buffer, LoaderUtils.extractUrlBase(url))
    },
  }
}

/**
 * 下载模型二进制内容并按需报告进度。
 * @param url 模型资源地址
 * @param onProgress 下载进度回调
 * @param signal 取消信号
 */
async function downloadModel(
  url: string,
  onProgress: ((event: ProgressEvent) => void) | undefined,
  signal: AbortSignal | undefined,
): Promise<ArrayBuffer> {
  const response = await fetch(url, {
    credentials: 'same-origin',
    signal: signal ?? null,
  })
  if (!response.ok) {
    throw new Error(`模型下载失败：HTTP ${String(response.status)}`)
  }
  const reader = response.body?.getReader()
  if (reader === undefined) return response.arrayBuffer()
  const total = Number(
    response.headers.get('X-File-Size') ??
      response.headers.get('Content-Length') ??
      0,
  )
  return readAll(reader, total, onProgress)
}

/**
 * 读取响应流全部字节并持续触发进度回调。
 * @param reader 响应体流读取器
 * @param total 资源总字节数，未知时为 0
 * @param onProgress 下载进度回调
 */
async function readAll(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  total: number,
  onProgress: ((event: ProgressEvent) => void) | undefined,
): Promise<ArrayBuffer> {
  const chunks: Uint8Array[] = []
  let loaded = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    chunks.push(value)
    loaded += value.byteLength
    onProgress?.(
      new ProgressEvent('progress', {
        lengthComputable: total > 0,
        loaded,
        total,
      }),
    )
  }
  const bytes = new Uint8Array(loaded)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes.buffer
}

/** 创建模型加载已取消的错误对象。 */
function abortError(): DOMException {
  return new DOMException('模型加载已取消', 'AbortError')
}

/**
 * 判断取消信号是否已触发中止。
 * @param signal 取消信号
 */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

/**
 * 下载并解析指定模型资源，若中途取消则抛出中止错误并清理资源。
 * @param url 模型资源地址
 * @param options 进度回调与取消信号
 * @param source 模型装载源
 */
export async function loadTwinModel(
  url: string,
  options: TwinModelLoadOptions = {},
  source: GltfSource = createGltfSource(),
): Promise<TwinModelAsset> {
  if (isAborted(options.signal)) throw abortError()
  const gltf = await source.loadAsync(
    url,
    (event) => {
      options.onProgress?.(
        event.loaded,
        event.lengthComputable ? event.total : 0,
      )
    },
    options.signal,
  )
  if (isAborted(options.signal)) {
    disposeSceneGraph(gltf.scene)
    throw abortError()
  }
  return { root: gltf.scene, clips: gltf.animations ?? [] }
}
