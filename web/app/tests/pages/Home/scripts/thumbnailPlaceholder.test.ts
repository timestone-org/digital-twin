/**
 * @fileoverview 验证缩略图占位图的确定性散列、伪随机序列与方块布局边界规则。
 */
import { describe, expect, it } from 'vitest'

import {
  createRandom,
  hashString,
  placeholderBlocks,
} from '@/pages/Home/scripts/thumbnailPlaceholder'

/** 确定性散列与伪随机生成契约。 */
describe('确定性散列与伪随机', () => {
  /** 验证相同字符串始终生成相同的散列值。 */
  it('同一个字符串散列成同一个数', () => {
    expect(hashString('dash-1')).toBe(hashString('dash-1'))
  })

  /** 验证不同字符串生成不同的散列值。 */
  it('不同字符串散列出不同的数', () => {
    expect(hashString('dash-1')).not.toBe(hashString('dash-2'))
  })

  /** 验证散列结果处于三十二位无符号整数范围内。 */
  it('散列值落在 32 位无符号范围内', () => {
    const hash = hashString('某个中文名字')
    expect(Number.isInteger(hash)).toBe(true)
    expect(hash).toBeGreaterThanOrEqual(0)
    expect(hash).toBeLessThan(2 ** 32)
  })

  /** 验证相同种子生成一致的伪随机序列。 */
  it('同一个种子吐出同一串数', () => {
    const first = createRandom(42)
    const second = createRandom(42)
    expect([first(), first(), first()]).toEqual([second(), second(), second()])
  })

  /** 验证伪随机数取值位于半开单位区间内。 */
  it('伪随机取值落在 [0, 1)', () => {
    const random = createRandom(7)
    for (let index = 0; index < 20; index += 1) {
      const value = random()
      expect(value).toBeGreaterThanOrEqual(0)
      expect(value).toBeLessThan(1)
    }
  })
})

/** 占位方块布局契约。 */
describe('占位方块', () => {
  /** 验证同一大屏标识生成的占位方块完全一致。 */
  it('同一个大屏 id 每次都生成完全一样的方块', () => {
    expect(placeholderBlocks('d-1')).toEqual(placeholderBlocks('d-1'))
  })

  /** 验证不同大屏标识生成不同的占位排布。 */
  it('不同大屏 id 生成不同的排布', () => {
    expect(placeholderBlocks('d-1')).not.toEqual(placeholderBlocks('d-2'))
  })

  /** 验证每个占位方块具有唯一键标识。 */
  it('方块的 key 各不相同，免得 v-for 拿下标当身份', () => {
    const keys = placeholderBlocks('d-3').map((block) => block.key)
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证所有占位方块均位于画布百分比边界内。 */
  it('方块不会跑出画面', () => {
    for (const block of placeholderBlocks('d-4')) {
      expect(block.leftPercent + block.widthPercent).toBeLessThanOrEqual(100)
      expect(block.topPercent + block.heightPercent).toBeLessThanOrEqual(100)
    }
  })
})
