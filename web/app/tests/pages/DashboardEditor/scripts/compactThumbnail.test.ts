/** @fileoverview 缩略图压缩预算与无法压缩时的原图兜底。 */
import { afterEach, expect, it, vi } from 'vitest'
import { compactThumbnail } from '@/pages/DashboardEditor/scripts/compactThumbnail'
const small = 'data:image/png;base64,AA'
const large = small + '1'.repeat(100000)
afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})
/** 验证小图直接返回、大图逐档压缩以及无法继续压缩时保留原图的策略。 */
it('小图不转码，大图逐档压缩，无法继续缩小时保留最小版本', async () => {
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 640
      naturalHeight = 360
      decode = vi.fn().mockResolvedValue(undefined)
    },
  )
  const drawImage = vi.fn()
  const encode = vi.fn().mockReturnValue(large)
  const canvas = document.createElement('canvas')
  const getContext = vi
    .spyOn(canvas, 'getContext')
    .mockReturnValue({ drawImage } as never)
  vi.spyOn(canvas, 'toDataURL').mockImplementation(encode)
  vi.spyOn(document, 'createElement').mockReturnValue(canvas)
  expect(await compactThumbnail(small)).toBe(small)
  expect(encode).not.toHaveBeenCalled()
  expect(await compactThumbnail(large)).toBe(large)
  expect(drawImage).toHaveBeenCalledTimes(4)
  const compressed = 'data:image/webp;base64,BB'
  encode.mockReturnValue(compressed)
  expect(await compactThumbnail(large)).toBe(compressed)
  getContext.mockReturnValue(null)
  expect(await compactThumbnail(large)).toBe(large)
})
