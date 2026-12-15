/**
 * @fileoverview 层级图导出工具契约：文件名清洗、尺寸门槛、SVG/PNG 生成与打印校验。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  download,
  ensureRasterSize,
  filename,
  pngBlob,
  printDrawing,
  svgBlob,
} from '@/pages/Tools/Hierarchy/scripts/exportDrawing'
import type { Drawing } from '@/pages/Tools/Hierarchy/scripts/types'

function sampleDrawing(width = 400, height = 300, svg?: string): Drawing {
  return {
    svg:
      svg ??
      '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
    width,
    height,
    nodeCount: 1,
    levelCount: 1,
    rows: [],
    positions: {},
    warnings: [],
  }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('exportDrawing', () => {
  it('清洗文件名非法字符与控制字符，空标题回退默认名称', () => {
    expect(filename('空压<A:B>\x01/图?')).toBe('空压_A_B___图_')
    expect(filename('')).toBe('层级图')
    expect(filename('a'.repeat(120))).toHaveLength(80)
  })

  it('download 创建并释放对象 URL，svgBlob 附加 XML 声明', async () => {
    const createUrl = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:1')
    const revokeUrl = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => undefined)

    const blob = svgBlob(sampleDrawing())
    expect(await blob.text()).toContain(
      '<?xml version="1.0" encoding="UTF-8"?>',
    )

    download(blob, 'chart.svg')
    expect(createUrl).toHaveBeenCalledWith(blob)
    expect(click).toHaveBeenCalledTimes(1)
    expect(revokeUrl).toHaveBeenCalledWith('blob:1')
  })

  it('ensureRasterSize 按面积给 2x/1x 缩放并拦截超大图纸', () => {
    expect(ensureRasterSize(sampleDrawing(1000, 1000))).toBe(2)
    expect(ensureRasterSize(sampleDrawing(6000, 5000))).toBe(1)
    expect(() => ensureRasterSize(sampleDrawing(10000, 9000))).toThrow(
      '图纸过大',
    )
    expect(() => ensureRasterSize(sampleDrawing(100, 20001))).toThrow(
      '图纸过大',
    )
  })

  it('pngBlob 正常导出 PNG 并在上下文缺失或 toBlob 返回空时报错释放 URL', async () => {
    const revokeUrl = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:svg')

    class FakeImage {
      src = ''
      decode = vi.fn().mockResolvedValue(undefined)
    }
    vi.stubGlobal('Image', FakeImage)

    const fillRect = vi.fn()
    const drawImage = vi.fn()
    const fakeCtx = { fillStyle: '', fillRect, drawImage }
    const outBlob = new Blob(['png'], { type: 'image/png' })

    const getContextSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(fakeCtx as unknown as CanvasRenderingContext2D)
    const toBlobSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation((cb) => cb(outBlob))

    const result = await pngBlob(sampleDrawing(100, 50))
    expect(result).toBe(outBlob)
    expect(fillRect).toHaveBeenCalledWith(0, 0, 200, 100)
    expect(drawImage).toHaveBeenCalledTimes(1)
    expect(revokeUrl).toHaveBeenCalledWith('blob:svg')

    toBlobSpy.mockImplementation((cb) => cb(null))
    await expect(pngBlob(sampleDrawing(100, 50))).rejects.toThrow(
      'PNG 导出失败',
    )

    getContextSpy.mockReturnValue(null)
    await expect(pngBlob(sampleDrawing(100, 50))).rejects.toThrow(
      '浏览器无法创建导出画布',
    )
  })

  it('printDrawing 写入打印样式和 SVG 节点并拦截畸形 XML', async () => {
    const focus = vi.fn()
    const print = vi.fn()
    const doc = document.implementation.createHTMLDocument('init')
    Object.defineProperty(doc, 'fonts', {
      value: { ready: Promise.resolve() },
      configurable: true,
    })
    const target = { document: doc, focus, print } as unknown as Window

    await printDrawing(target, sampleDrawing(800, 600), '能源图')
    expect(doc.title).toBe('能源图')
    expect(doc.head.textContent).toContain('800px 600px')
    expect(doc.body.querySelector('svg')).not.toBeNull()
    expect(focus).toHaveBeenCalledTimes(1)
    expect(print).toHaveBeenCalledTimes(1)

    await expect(
      printDrawing(target, sampleDrawing(800, 600, '<svg><broken>'), '坏图'),
    ).rejects.toThrow('图纸无法打印')
  })
})
