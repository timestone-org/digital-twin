/** @fileoverview 画布截图输出格式、异常传播与 WebGL 快照替身协调契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  __resetGlSnapshots,
  registerGlSnapshot,
} from '@dt/three-core/glCapture'

import { captureCanvas } from '@/features/ai/captureWithGl'

const toPng = vi.hoisted(() => vi.fn())

vi.mock('html-to-image', () => ({ toPng }))

const PNG = 'data:image/png;base64,iVBORw0KGgo=' // 截图替身返回值样例

/**
 * 创建指定宽度的测试舞台元素。
 * @param width 舞台元素宽度
 */
function stage(width: number): HTMLElement {
  const element = document.createElement('div')
  Object.defineProperty(element, 'offsetWidth', { value: width })
  return element
}

/**
 * 向舞台挂载并注册用于测试的 WebGL 画布快照源。
 * @param root 舞台根元素
 * @param snapshot 生成替代画布的回调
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

/** 创建用于替换 WebGL 画布的二维画布元素。 */
function substitute(): HTMLCanvasElement {
  return document.createElement('canvas')
}

beforeEach(() => {
  toPng.mockReset()
  toPng.mockResolvedValue(PNG)
})

afterEach(() => {
  __resetGlSnapshots()
})

/** 画布截图行为测试。 */
describe('截画布', () => {
  /** 验证返回值为裸 data URL 字符串。 */
  it('交出去的是裸的 dataUrl 串', async () => {
    const got = await captureCanvas(stage(1920))
    expect(got).toBe(PNG)
  })

  /** 验证截图前移除舞台缩放样式。 */
  it('把舞台上的缩放摘掉再截', async () => {
    await captureCanvas(stage(1920))
    expect(toPng.mock.calls[0]?.[1]).toMatchObject({
      style: { transform: 'none' },
    })
  })

  /** 验证舞台宽度小于目标宽度时不放大像素比。 */
  it('不放大：舞台比出图宽度窄时按原尺寸出', async () => {
    await captureCanvas(stage(640))
    const options = toPng.mock.calls[0]?.[1] as { pixelRatio: number }
    expect(options.pixelRatio).toBe(1)
  })

  /** 验证舞台未挂载时抛出错误。 */
  it('还没挂载就抛，不给一张空图', async () => {
    await expect(captureCanvas(null)).rejects.toThrow(/无法生成截图/)
  })

  /** 验证舞台宽度为零时抛出错误。 */
  it('舞台此刻没有宽度也抛', async () => {
    await expect(captureCanvas(stage(0))).rejects.toThrow(/无法生成截图/)
  })

  /** 验证底层截图失败时透传异常。 */
  it('截图库自己失败时如实抛出去', async () => {
    toPng.mockRejectedValue(new Error('canvas tainted'))
    await expect(captureCanvas(stage(1920))).rejects.toThrow(/canvas tainted/)
  })

  /** 验证截图期间 WebGL 替身就位并在完成后清理。 */
  it('截图库开拍那一刻替身已就位', async () => {
    const root = stage(1920)
    const copy = substitute()
    const host = glHostIn(root, () => copy)
    toPng.mockImplementation(() => {
      expect(host.style.visibility).toBe('hidden')
      expect(host.nextSibling).toBe(copy)
      return Promise.resolve(PNG)
    })

    await captureCanvas(root)

    expect(toPng).toHaveBeenCalledTimes(1)
    expect(root.contains(copy)).toBe(false)
  })
})
