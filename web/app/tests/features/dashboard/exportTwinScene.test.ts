/** @fileoverview 验证孪生导出的屏幕尺寸、可见图层与失败后的画布恢复。 */
import { registerGlSnapshot } from '@dt/three-core/glCapture'
import { toBlob } from 'html-to-image'
import { afterEach, expect, it, vi } from 'vitest'
import { exportTwinScene } from '@/features/dashboard/exportTwinScene'

vi.mock('html-to-image', () => ({ toBlob: vi.fn() }))
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.mocked(toBlob).mockReset()
})

/**
 * 构造孪生场景导出测试所需的 DOM 与快照夹具。
 * @param width 舞台宽度像素
 * @param height 舞台高度像素
 */
function fixture(width = 1600, height = 900) {
  const stage = document.createElement('div')
  const gl = document.createElement('canvas')
  const card = document.createElement('section')
  const button = document.createElement('button')
  const copy = document.createElement('canvas')
  stage.append(gl, card, button)
  Object.defineProperties(stage, {
    offsetWidth: { value: width },
    offsetHeight: { value: height },
  })
  vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, 0, 7680, 4320),
  )
  const release = registerGlSnapshot({ host: gl, snapshot: () => copy })
  return { stage, gl, card, button, copy, release }
}

/** 验证导出比例封顶、图层筛选与快照清理行为。 */
it('4K 封顶并保留空间卡、卡片子元素和模型快照，过滤原画布及悬浮按钮', async () => {
  const { stage, gl, card, button, copy, release } = fixture()
  const value = document.createElement('span')
  card.append(value)
  const blob = new Blob(['png'], { type: 'image/png' })
  vi.mocked(toBlob).mockImplementation((_, options) => {
    expect(options?.pixelRatio).toBe(2.4)
    expect(
      [card, value, copy, gl, button].map((el) => options?.filter?.(el)),
    ).toEqual([true, true, true, false, false])
    return Promise.resolve(blob)
  })
  try {
    expect(await exportTwinScene(stage, [gl, card])).toBe(blob)
    expect(stage.contains(copy)).toBe(false)
    expect(gl.style.visibility).toBe('')
  } finally {
    release()
  }
})

/** 验证空尺寸、生成失败或缺失快照时拒绝导出。 */
it('未显示或无法生成图片时拒绝空白下载', async () => {
  const empty = fixture(0)
  try {
    await expect(exportTwinScene(empty.stage, [])).rejects.toThrow('没有可导出')
  } finally {
    empty.release()
  }
  const item = fixture()
  vi.mocked(toBlob).mockResolvedValue(null)
  try {
    await expect(exportTwinScene(item.stage, [item.gl])).rejects.toThrow(
      '未能生成 PNG',
    )
  } finally {
    item.release()
  }
  await expect(exportTwinScene(item.stage, [item.gl])).rejects.toThrow(
    '无法读取',
  )
})

/** 验证导出超时时恢复画布可见性并中止素材请求。 */
it('合成超过等待时间时还原原画布并中止素材读取', async () => {
  vi.useFakeTimers()
  const item = fixture()
  vi.mocked(toBlob).mockImplementation(() => new Promise(() => {}))
  try {
    const rejected = expect(
      exportTwinScene(item.stage, [item.gl]),
    ).rejects.toThrow('合成超时')
    await vi.runAllTimersAsync()
    await rejected
    expect(item.gl.style.visibility).toBe('')
    expect(item.stage.contains(item.copy)).toBe(false)
    expect(
      vi.mocked(toBlob).mock.calls[0]?.[1]?.fetchRequestInit?.signal?.aborted,
    ).toBe(true)
  } finally {
    item.release()
  }
})
