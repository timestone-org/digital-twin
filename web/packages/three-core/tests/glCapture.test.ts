/**
 * @fileoverview 验证 WebGL 快照登记筛选、内核快照容错、并发替身生命周期及释放注销契约。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  __resetGlSnapshots,
  glSnapshotsWithin,
  registerCoreSnapshot,
  registerGlSnapshot,
  snapshotSceneCore,
  withGlSubstitutes,
} from '../src/glCapture'
import { createSceneCore, disposeScene, type SceneCore } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'

/**
 * 在指定根节点下创建并挂载测试快照源。
 * @param root 快照源所属根元素
 */
function sourceUnder(root: HTMLElement) {
  const host = document.createElement('canvas')
  root.append(host)
  return { host, snapshot: () => null }
}

/** 创建无头场景内核及宿主容器。 */
function createCore(): { core: SceneCore; container: HTMLDivElement } {
  const container = document.createElement('div')
  const core = createSceneCore({
    container,
    renderer: createHeadlessRenderer(),
  })
  return { core, container }
}

/** 安装画布二维绘图上下文测试桩。 */
function stubContext2d(): { drawImage: ReturnType<typeof vi.fn> } {
  const context = { drawImage: vi.fn() }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  )
  return context
}

afterEach(() => {
  __resetGlSnapshots()
  vi.restoreAllMocks()
})

/** 验证快照源登记、范围筛选与注销行为。 */
describe('登记与筛选', () => {
  /** 验证仅返回指定根元素范围内的快照源。 */
  it('只给出截图根下面的快照源', () => {
    const rootA = document.createElement('div')
    const rootB = document.createElement('div')
    const inA = sourceUnder(rootA)

    registerGlSnapshot(inA)
    registerGlSnapshot(sourceUnder(rootB))

    expect(glSnapshotsWithin(rootA).map((one) => one.host)).toEqual([inA.host])
    expect(glSnapshotsWithin(rootB)).toHaveLength(1)
  })

  /** 验证注销后移除快照源且支持重复调用。 */
  it('注销后就找不到了，重复注销也不出事', () => {
    const root = document.createElement('div')
    const unregister = registerGlSnapshot(sourceUnder(root))

    unregister()
    unregister()

    expect(glSnapshotsWithin(root)).toHaveLength(0)
  })
})

/** 验证场景内核快照生成及异常兜底行为。 */
describe('内核快照', () => {
  /** 验证快照时触发渲染并将画面绘制到同尺寸画布。 */
  it('先画一帧，再拷进一张同尺寸的 2D 画布', () => {
    const { core } = createCore()
    const context = stubContext2d()

    const copy = snapshotSceneCore(core)

    const renderer = core.renderer as ReturnType<typeof createHeadlessRenderer>
    expect(renderer.renders).toHaveLength(1)
    expect(copy?.width).toBe(core.renderer.domElement.width)
    expect(copy?.height).toBe(core.renderer.domElement.height)
    expect(context.drawImage).toHaveBeenCalledWith(
      core.renderer.domElement,
      0,
      0,
    )
    disposeScene(core)
  })

  /** 验证渲染异常时安全返回空值而不向外抛出。 */
  it('渲染那一步抛了就给 null，不把异常漏出去', () => {
    const { core } = createCore()
    stubContext2d()
    core.renderer.render = () => {
      throw new Error('context lost')
    }

    expect(snapshotSceneCore(core)).toBeNull()
    disposeScene(core)
  })

  /** 验证无法获取二维绘图上下文时返回空值。 */
  it('拿不到 2D 上下文也给 null', () => {
    const { core } = createCore()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null)

    expect(snapshotSceneCore(core)).toBeNull()
    disposeScene(core)
  })

  /** 验证画布尺寸为零时返回空值。 */
  it('画布此刻没有尺寸也给 null', () => {
    const { core } = createCore()
    stubContext2d()
    core.renderer.domElement.width = 0

    expect(snapshotSceneCore(core)).toBeNull()
    disposeScene(core)
  })
})

/** 验证快照期间画布替身挂载、并发共享与还原契约。 */
describe('WebGL 替身', () => {
  /** 验证并发调用共用替身且在最后一次任务结束后恢复显示。 */
  it('运行态导出与缩略图并发时共用同一替身，最后一次完成才还原', async () => {
    const root = document.createElement('div')
    const source = glHostIn(root, () => document.createElement('canvas'))
    /** 结束首个并发替身任务。 */
    let finish = () => {}
    const first = withGlSubstitutes(
      root,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve
        }),
    )
    try {
      await withGlSubstitutes(root, async () => {
        expect(root.children).toHaveLength(2)
        await Promise.resolve()
      })
      expect(source.style.visibility).toBe('hidden')
    } finally {
      finish()
      await first
    }
    expect(source.style.visibility).toBe('')
    expect(root.children).toHaveLength(1)
  })
  /**
   * 在根元素下挂载带内联样式的画布并登记为快照源。
   * @param root 快照源所属根元素
   * @param snapshot 生成快照画布的回调函数
   */
  function glHostIn(
    root: HTMLElement,
    snapshot: () => HTMLCanvasElement | null,
  ): HTMLCanvasElement {
    const host = document.createElement('canvas')
    host.style.cssText = 'position: absolute; inset: 0px; width: 100%;'
    root.append(host)
    registerGlSnapshot({ host, snapshot })
    return host
  }

  /** 验证替身继承原画布样式并在任务结束后清理还原。 */
  it('替身照抄本体的内联样式，跑完恢复原状', async () => {
    const root = document.createElement('div')
    const copy = document.createElement('canvas')
    const host = glHostIn(root, () => copy)

    await withGlSubstitutes(root, () => {
      expect(host.style.visibility).toBe('hidden')
      expect(host.nextSibling).toBe(copy)
      expect(copy.style.position).toBe('absolute')
      expect(copy.style.width).toBe('100%')
      return Promise.resolve('ok')
    })

    expect(root.contains(copy)).toBe(false)
    expect(host.style.visibility).toBe('')
  })

  /** 验证异步任务抛出异常时仍清理替身并恢复原画布可见性。 */
  it('run 抛出时也把替身摘掉、本体放回来', async () => {
    const root = document.createElement('div')
    const copy = document.createElement('canvas')
    const host = glHostIn(root, () => copy)

    await expect(
      withGlSubstitutes(root, () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow(/boom/)

    expect(root.contains(copy)).toBe(false)
    expect(host.style.visibility).toBe('')
  })

  /** 验证快照返回空值时保留原画布且不插入替身。 */
  it('快照给 null 的那一处保持原状，不隐藏本体', async () => {
    const root = document.createElement('div')
    const host = glHostIn(root, () => null)

    await withGlSubstitutes(root, () => {
      expect(host.style.visibility).toBe('')
      expect(root.children).toHaveLength(1)
      return Promise.resolve('ok')
    })

    expect(root.children).toHaveLength(1)
  })

  /** 验证不处理指定根元素以外的快照源。 */
  it('根之外的快照源一概不碰', async () => {
    const elsewhere = document.createElement('div')
    const copy = document.createElement('canvas')
    const host = glHostIn(elsewhere, () => copy)

    await withGlSubstitutes(document.createElement('div'), () => {
      expect(host.style.visibility).toBe('')
      expect(elsewhere.contains(copy)).toBe(false)
      return Promise.resolve('ok')
    })
  })
})

/** 验证场景内核创建与销毁时的自动快照登记契约。 */
describe('内核登记', () => {
  /** 验证创建内核时登记快照并在销毁后移除登记。 */
  it('createSceneCore 建好即登记，disposeScene 即注销', () => {
    const { core, container } = createCore()

    expect(glSnapshotsWithin(container).map((one) => one.host)).toEqual([
      core.renderer.domElement,
    ])

    disposeScene(core)
    expect(glSnapshotsWithin(container)).toHaveLength(0)
  })

  /** 验证重复登记同一内核不会产生重复记录。 */
  it('重复登记同一内核不出双份', () => {
    const { core, container } = createCore()
    registerCoreSnapshot(core)

    expect(glSnapshotsWithin(container)).toHaveLength(1)
    disposeScene(core)
  })
})
