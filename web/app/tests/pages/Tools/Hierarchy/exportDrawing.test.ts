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

/**
 * 构造导出测试使用的图纸对象。
 * @param width 图纸宽度。
 * @param height 图纸高度。
 * @param svg 可选的自定义 SVG 内容。
 */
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

/** 层级图导出工具契约测试。 */
describe('exportDrawing', () => {
  /** 验证文件名非法字符清洗、空标题回退与长度截断。 */
  it('清洗文件名非法字符与控制字符，空标题回退默认名称', () => {
    expect(filename('空压<A:B>\x01/图?')).toBe('空压_A_B___图_')
    expect(filename('')).toBe('层级图')
    expect(filename('a'.repeat(120))).toHaveLength(80)
  })

  /** 验证下载流程创建并释放对象 URL 且 SVG Blob 包含 XML 声明。 */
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

  /** 验证栅格化尺寸门槛按面积选择缩放倍数并拒绝超大图纸。 */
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

  /** 验证 PNG 导出成功路径以及画布上下文或导出结果缺失时的错误处理。 */
  it('pngBlob 正常导出 PNG 并在上下文缺失或 toBlob 返回空时报错释放 URL', async () => {
    const revokeUrl = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => undefined)
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:svg')

    /** 用于 PNG 导出测试的图片替身。 */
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

  /** 验证打印流程写入样式与 SVG 并拒绝畸形 XML。 */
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
