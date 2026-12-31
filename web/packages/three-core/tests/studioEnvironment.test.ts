/** @fileoverview 环境光加载成功、失败、卸载竞态与内置 EXR 的解码契约。 */
import { readFile } from 'node:fs/promises'
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'
import { EXRLoader } from 'three/examples/jsm/loaders/EXRLoader.js'
import {
  __resetStudioEnvironment,
  attachStudioEnvironment,
  loadStudioEnvironment,
} from '../src/studioEnvironment'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  __resetStudioEnvironment()
})

/** 验证环境光加载失败时保留补光并记录降级状态。 */
it('加载失败保留补光并标记降级', async () => {
  const scene = new THREE.Scene()
  const fallback = new THREE.Group()
  const cancel = attachStudioEnvironment(scene, fallback, () =>
    Promise.reject(new Error('unavailable')),
  )
  await vi.waitFor(() =>
    expect(scene.userData['environmentStatus']).toBe('fallback'),
  )
  expect(fallback.visible).toBe(true)
  expect(scene.environment).toBeNull()
  cancel()
})

/** 验证取消挂载后迟到完成的纹理被释放且不写入场景。 */
it('卸载后迟到的纹理释放且不写回场景', async () => {
  const scene = new THREE.Scene()
  const texture = new THREE.Texture()
  const dispose = vi.spyOn(texture, 'dispose')
  /** 延迟完成的纹理 promise 解析回调占位。 */
  let finish: (texture: THREE.Texture) => void = () => {}
  const pending = new Promise<THREE.Texture>((resolve) => {
    finish = resolve
  })
  const cancel = attachStudioEnvironment(
    scene,
    new THREE.Group(),
    () => pending,
  )
  cancel()
  finish(texture)
  await vi.waitFor(() => expect(dispose).toHaveBeenCalledOnce())
  expect(scene.environment).toBeNull()
})

/** 验证内置环境贴图按线性 HDR 格式与原方向解码。 */
it('内置环境图解码为线性 HDR 且遵循 EXR 的上下方向', async () => {
  const bytes = await readFile('packages/three-core/src/assets/forest.exr')
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(bytes)))
  const texture = await loadStudioEnvironment(new AbortController().signal)
  expect(texture).toBeInstanceOf(THREE.DataTexture)
  expect(texture.colorSpace).toBe(THREE.LinearSRGBColorSpace)
  expect(texture.flipY).toBe(false)
  expect(texture.type).toBe(THREE.HalfFloatType)
  texture.dispose()
})

/** 验证环境贴图请求返回失败状态码时直接报错而不进入解码。 */
it('环境图 HTTP 失败不交给解码器', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
  )
  await expect(
    loadStudioEnvironment(new AbortController().signal),
  ).rejects.toThrow('环境光资源加载失败')
})

/** 模拟解码器返回最小有效 HDR 纹理数据。 */
function stubDecoder() {
  return vi.spyOn(EXRLoader.prototype, 'parse').mockReturnValue({
    header: {},
    width: 1,
    height: 1,
    data: new Uint16Array(4),
    format: THREE.RGBAFormat,
    colorSpace: THREE.LinearSRGBColorSpace,
    type: THREE.HalfFloatType,
  })
}

/** 返回包含空二进制负载的成功响应。 */
function okResponse(): Promise<Response> {
  return Promise.resolve(new Response(new ArrayBuffer(8)))
}

/** 验证多个场景共享单次下载与解码且各自获得独立纹理实例。 */
it('多个场景共用一次下载与解码，各自拿到自己的纹理', async () => {
  const fetcher = vi.fn(okResponse)
  vi.stubGlobal('fetch', fetcher)
  const parse = stubDecoder()

  const first = await loadStudioEnvironment(new AbortController().signal)
  const second = await loadStudioEnvironment(new AbortController().signal)

  expect(fetcher).toHaveBeenCalledOnce()
  expect(parse).toHaveBeenCalledOnce()
  expect(second).not.toBe(first)
  first.dispose()
  second.dispose()
})

/** 验证加载失败后再次请求会重新发起加载。 */
it('上一次失败后下一次重新加载', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockImplementationOnce(okResponse)
  vi.stubGlobal('fetch', fetcher)
  stubDecoder()

  await expect(
    loadStudioEnvironment(new AbortController().signal),
  ).rejects.toThrow('环境光资源加载失败')
  const texture = await loadStudioEnvironment(new AbortController().signal)

  expect(texture).toBeInstanceOf(THREE.DataTexture)
  texture.dispose()
})

/** 验证单个调用方取消不会中止其他调用方共享的加载任务。 */
it('一个调用方取消不影响共用的那份', async () => {
  vi.stubGlobal('fetch', vi.fn(okResponse))
  stubDecoder()
  const controller = new AbortController()

  const cancelled = loadStudioEnvironment(controller.signal)
  const kept = loadStudioEnvironment(new AbortController().signal)
  controller.abort()

  await expect(cancelled).rejects.toBeDefined()
  const texture = await kept
  expect(texture).toBeInstanceOf(THREE.DataTexture)
  texture.dispose()
})
