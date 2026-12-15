/**
 * @fileoverview 导出落盘：文件名要能真的写进文件系统，对象 URL 要释放。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downloadBytes,
  downloadCsv,
  downloadJson,
  downloadText,
  downloadUrl,
  toFileName,
} from '@/utils/downloadJson'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('文件名规整', () => {
  it('原样保留正常名字', () => {
    expect(toFileName('产线总览')).toBe('产线总览')
  })

  it('把路径分隔符与保留字符换成下划线', () => {
    expect(toFileName('a/b:c*d?e"f<g>h|i')).toBe('a_b_c_d_e_f_g_h_i')
  })

  it('整串都被滤掉时给兜底名', () => {
    expect(toFileName('///')).toBe('dashboard')
    expect(toFileName('  ')).toBe('dashboard')
  })
})

describe('触发下载', () => {
  it('按规整后的名字下载，并把对象 URL 释放掉', () => {
    const created = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:probe')
    const revoked = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})
    const anchor = document.createElement('a')
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {})
    vi.spyOn(document, 'createElement').mockReturnValue(anchor)

    downloadJson({ name: '总览' }, 'a/b')

    expect(created).toHaveBeenCalledTimes(1)
    expect(anchor.download).toBe('a_b.json')
    expect(click).toHaveBeenCalledTimes(1)
    expect(revoked).toHaveBeenCalledWith('blob:probe')
  })

  it('downloadText 与 downloadCsv 按对应扩展名和 MIME 触发下载', () => {
    const blobs: Blob[] = []
    vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
      blobs.push(blob as Blob)
      return 'blob:text'
    })
    const revoked = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})
    const anchor = document.createElement('a')
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {})
    vi.spyOn(document, 'createElement').mockReturnValue(anchor)

    downloadText('{"a":1}', 'style/pack')
    expect(anchor.download).toBe('style_pack.json')
    expect(blobs[0]?.type).toBe('application/json')

    downloadCsv('a,b\n1,2', 'export:data')
    expect(anchor.download).toBe('export_data.csv')
    expect(blobs[1]?.type).toBe('text/csv;charset=utf-8')
    expect(click).toHaveBeenCalledTimes(2)
    expect(revoked).toHaveBeenCalledTimes(2)
  })

  it('downloadBytes 保留扩展名并在空名时兜底，downloadUrl 直接触发链接点击', () => {
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:bytes')
    const revoked = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})
    const anchor = document.createElement('a')
    const click = vi.spyOn(anchor, 'click').mockImplementation(() => {})
    vi.spyOn(document, 'createElement').mockReturnValue(anchor)

    downloadBytes(new Blob(['raw']), '///')
    expect(anchor.download).toBe('原件')
    expect(revoked).toHaveBeenCalledWith('blob:bytes')

    downloadUrl('/oss/file.png', 'pic/01.png')
    expect(anchor.href).toContain('/oss/file.png')
    expect(anchor.download).toBe('pic_01.png')
    expect(click).toHaveBeenCalledTimes(2)
  })
})
