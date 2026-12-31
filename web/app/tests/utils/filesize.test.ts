/** @fileoverview 字节数按 1024 进制格式化的契约测试。 */
import { describe, expect, it } from 'vitest'

import { formatSize } from '@/utils/filesize'

/** 验证字节数可读格式换算与边界处理。 */
describe('字节数', () => {
  /** 验证小于 1024 字节时直接以 B 为单位显示。 */
  it('不足一档就按字节写', () => {
    expect(formatSize(0)).toBe('0 B')
    expect(formatSize(999)).toBe('999 B')
  })

  /** 验证单位换算按 1024 进制而非 1000 进制进位。 */
  it('按 1024 进位，不是 1000', () => {
    expect(formatSize(1024)).toBe('1 KB')
    expect(formatSize(1000)).toBe('1000 B')
    expect(formatSize(256 * 1024 * 1024)).toBe('256 MB')
  })

  /** 验证整除数值不输出多余小数零。 */
  it('整数不补 .0——那读起来像是量出来的精度', () => {
    expect(formatSize(2 * 1024 * 1024)).toBe('2 MB')
  })

  /** 验证小数仅在数值小于十时保留一位。 */
  it('小数只在个位数档留一位', () => {
    expect(formatSize(1536)).toBe('1.5 KB')
    expect(formatSize(15 * 1024 + 512)).toBe('16 KB')
  })

  /** 验证最大显示单位封顶在 GB。 */
  it('顶到 GB 就不再进位', () => {
    expect(formatSize(2048 * 1024 * 1024 * 1024)).toBe('2048 GB')
  })

  /** 验证负数输入按 0 B 显示。 */
  it('负数按 0 处理，不写出「-1 B」这种读不通的值', () => {
    expect(formatSize(-1)).toBe('0 B')
  })
})
