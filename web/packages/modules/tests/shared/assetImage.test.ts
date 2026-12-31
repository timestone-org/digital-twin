/** @fileoverview 验证素材引用判别、地址解析与横幅背景铺法契约。 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  __resetAssetImages,
  configureAssetImages,
  isAssetRef,
  resolveImageValue,
} from '../../src/shared/assetImage'
import { bannerBackground } from '../../src/shared/background'
import { readCardItems } from '../../src/modules/info-card/cells'

const ID = '018f3a2b-4c5d-7e8f-9a0b-1c2d3e4f5a6b' // 测试用素材 ID
const REF = `asset:${ID}` // 测试用素材引用串

afterEach(() => {
  __resetAssetImages()
})

/** 验证素材引用前缀判别规则。 */
describe('引用判别', () => {
  /** 验证仅识别以 asset: 开头的引用字符串。 */
  it('只认 asset: 开头，前后空白不算数', () => {
    expect(isAssetRef(REF)).toBe(true)
    expect(isAssetRef(`  ${REF}  `)).toBe(true)
    expect(isAssetRef('https://example.com/a.png')).toBe(false)
    expect(isAssetRef('linear-gradient(#000, #fff)')).toBe(false)
    expect(isAssetRef('')).toBe(false)
  })
})

/** 验证素材引用解析行为。 */
describe('摊平', () => {
  /** 验证图标与背景按各自资源类型使用对应路径前缀。 */
  it('卡片图标使用图标前缀，背景仍使用图片前缀', () => {
    configureAssetImages(
      (ref, kind = 'image') => `/oss/${kind}s/${ref.slice('asset:'.length)}`,
    )
    expect(readCardItems([{ icon: REF }])[0]?.icon).toBe(`/oss/icons/${ID}`)
    expect(bannerBackground(REF)).toBe(
      `url("/oss/images/${ID}") center bottom / 100% 100% no-repeat`,
    )
  })
  /** 验证配置解析器后可将素材引用转换为实际地址。 */
  it('装了解析器就换成地址', () => {
    configureAssetImages((ref) => `/oss/images/${ref.slice('asset:'.length)}`)

    expect(resolveImageValue(REF)).toBe(`/oss/images/${ID}`)
  })

  /** 验证普通 URL 与 CSS 值原样返回且不调用解析器。 */
  it('URL 与 CSS 值原样过，绝不进解析器', () => {
    configureAssetImages(() => '/oss/never')

    expect(resolveImageValue('https://example.com/a.png')).toBe(
      'https://example.com/a.png',
    )
    expect(resolveImageValue('linear-gradient(#000, #fff)')).toBe(
      'linear-gradient(#000, #fff)',
    )
    expect(resolveImageValue('')).toBe('')
  })

  /** 验证未配置解析器时素材引用返回空字符串。 */
  it('没装解析器时给空串，不把 asset: 原样漏出去', () => {
    expect(resolveImageValue(REF)).toBe('')
  })

  /** 验证解析器返回空字符串时直接透传空字符串。 */
  it('解析器返回空串（素材已删）时也给空串', () => {
    configureAssetImages(() => '')

    expect(resolveImageValue(REF)).toBe('')
  })
})

/** 验证横幅背景对素材引用的解析与包装行为。 */
describe('横幅铺法', () => {
  /** 验证素材引用解析成功后包装为整宽贴底背景声明。 */
  it('素材引用先摊成地址再包成整宽贴底', () => {
    configureAssetImages(() => `/oss/images/${ID}`)

    expect(bannerBackground(REF)).toBe(
      `url("/oss/images/${ID}") center bottom / 100% 100% no-repeat`,
    )
  })

  /** 验证无法解析素材地址时返回空字符串。 */
  it('摊不出地址时按没填处理，不包出一条必坏的 url()', () => {
    expect(bannerBackground(REF)).toBe('')
  })
})
