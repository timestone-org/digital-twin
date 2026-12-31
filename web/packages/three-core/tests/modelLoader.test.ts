/**
 * @fileoverview 验证模型装载的解码器前缀、场景与动画返回、进度回传、取消释放与下载错误契约。
 */
import * as THREE from 'three'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { configureTwinModelHost, resetTwinModelHost } from '../src/host'
import { describe, expect, it, vi } from 'vitest'

import {
  createGltfSource,
  disposeGltfDecoders,
  loadTwinModel,
  type GltfSource,
} from '../src/modelLoader'

/** 创建包含单个立方体网格的测试场景根对象。 */
function scene(): THREE.Object3D {
  const root = new THREE.Group()
  root.add(
    new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial(),
    ),
  )
  return root
}

/**
 * 构造指定字节数的加载进度事件。
 * @param loaded 已加载字节数
 * @param total 总字节数
 */
function progressEvent(loaded: number, total: number): ProgressEvent {
  return new ProgressEvent('progress', {
    lengthComputable: total > 0,
    loaded,
    total,
  })
}

/**
 * 创建按顺序触发进度事件并返回指定场景的装载源测试桩。
 * @param root 解析返回的场景根对象
 * @param events 需要回放的进度事件列表
 */
function sourceOf(
  root: THREE.Object3D,
  events: ProgressEvent[] = [],
): GltfSource {
  return {
    loadAsync: (_url, onProgress) => {
      for (const event of events) onProgress?.(event)
      return Promise.resolve({ scene: root })
    },
  }
}

/** 验证模型装载结果、进度回调、取消释放与异常传播行为。 */
describe('模型装载', () => {
  /** 验证解码器路径与宿主配置的部署前缀一致。 */
  it('解码器与应用入口共用部署前缀', () => {
    configureTwinModelHost({
      resolveModelUrl: () => '',
      dracoDecoderPath: '/ai/draco/',
    })
    const decoderPath = vi.spyOn(DRACOLoader.prototype, 'setDecoderPath')
    disposeGltfDecoders()
    try {
      createGltfSource()
      expect(decoderPath).toHaveBeenCalledWith('/ai/draco/')
    } finally {
      disposeGltfDecoders()
      decoderPath.mockRestore()
      resetTwinModelHost()
    }
  })

  /** 验证解析成功后返回对应的模型根节点与空动画列表。 */
  it('解析成功时把 gltf 的场景交出去', async () => {
    const root = scene()

    await expect(
      loadTwinModel('/m.glb', {}, sourceOf(root)),
    ).resolves.toStrictEqual({ root, clips: [] })
  })

  /** 验证模型自带的动画剪辑与场景节点一并返回。 */
  it('模型自带的动画剪辑跟着交出来，不被丢掉', async () => {
    const root = scene()
    const clip = new THREE.AnimationClip('转动', -1, [])
    const source = {
      loadAsync: () => Promise.resolve({ scene: root, animations: [clip] }),
    }

    const asset = await loadTwinModel('/m.glb', {}, source)

    expect(asset.clips).toEqual([clip])
  })

  /** 验证进度回调接收已加载与总字节数。 */
  it('进度按已下载与总字节回传', async () => {
    const onProgress = vi.fn()

    await loadTwinModel(
      '/m.glb',
      { onProgress },
      sourceOf(scene(), [progressEvent(30, 100)]),
    )

    expect(onProgress).toHaveBeenCalledWith(30, 100)
  })

  /** 验证总长度未知时进度回调报告总字节数为零。 */
  it('服务端没给长度时总字节报 0，不拿 0 当分母', async () => {
    const onProgress = vi.fn()

    await loadTwinModel(
      '/m.glb',
      { onProgress },
      sourceOf(scene(), [progressEvent(30, 0)]),
    )

    expect(onProgress).toHaveBeenCalledWith(30, 0)
  })

  /** 验证传入已中止信号时直接抛出取消异常且不发起装载。 */
  it('传入时已中止的信号直接抛 AbortError，不发请求', async () => {
    const controller = new AbortController()
    controller.abort()
    const loadAsync = vi.fn(() => Promise.resolve({ scene: scene() }))

    await expect(
      loadTwinModel('/m.glb', { signal: controller.signal }, { loadAsync }),
    ).rejects.toThrow('模型加载已取消')
    expect(loadAsync).not.toHaveBeenCalled()
  })

  /** 验证解析完成前被取消时抛出异常并释放已创建的几何与材质。 */
  it('解析途中被取消时抛 AbortError 并释放已解析出来的资源', async () => {
    const controller = new AbortController()
    const root = scene()
    const mesh = root.children[0] as THREE.Mesh
    const geometryDispose = vi.spyOn(mesh.geometry, 'dispose')
    const materialDispose = vi.spyOn(mesh.material as THREE.Material, 'dispose')
    const source: GltfSource = {
      loadAsync: () => {
        controller.abort()
        return Promise.resolve({ scene: root })
      },
    }

    await expect(
      loadTwinModel('/m.glb', { signal: controller.signal }, source),
    ).rejects.toThrow('模型加载已取消')
    expect(geometryDispose).toHaveBeenCalledTimes(1)
    expect(materialDispose).toHaveBeenCalledTimes(1)
  })

  /** 验证装载器失败时原样抛出错误。 */
  it('装载器出错时原样上抛', async () => {
    const source: GltfSource = {
      loadAsync: () => Promise.reject(new Error('HTTP 404')),
    }

    await expect(loadTwinModel('/m.glb', {}, source)).rejects.toThrow(
      'HTTP 404',
    )
  })

  /** 验证默认装载器提供异步装载方法。 */
  it('缺省装载器是一个真 GLTFLoader', () => {
    expect(typeof createGltfSource().loadAsync).toBe('function')
  })
})

/** 验证默认装载器下载阶段的取消传播与失败处理。 */
describe('缺省装载器的下载', () => {
  /** 验证取消加载时同步中止进行中的网络请求。 */
  it('取消时把在途的下载一起掐掉', async () => {
    let seen: AbortSignal | undefined
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: string, init?: RequestInit) => {
        const signal = init?.signal ?? undefined
        seen = signal
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'))
          })
        })
      }),
    )
    const controller = new AbortController()

    const pending = loadTwinModel('/m.glb', { signal: controller.signal })
    controller.abort()

    await expect(pending).rejects.toThrow()
    expect(seen?.aborted).toBe(true)
    vi.unstubAllGlobals()
  })

  /** 验证下载返回失败状态码时直接报错而不进入解析阶段。 */
  it('HTTP 失败时报出状态码，不交给解析器', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
    )

    await expect(loadTwinModel('/m.glb')).rejects.toThrow('404')
    vi.unstubAllGlobals()
  })
})
