/**
 * @fileoverview 验证图标与底图素材解析槽的独立注入、未注入兜底行为以及悬空图标引用诊断契约。
 */
import { assetUrl } from '@dt/contracts'
import { afterEach, describe, expect, it } from 'vitest'

import {
  __resetTwin2dAssets,
  configureTwin2dAssets,
  twin2dAssetsConfigured,
  twin2dIconUrl,
  twin2dImageUrl,
} from '../src/assets'
import { canvasBackdropStyles } from '../src/canvasBackdrop'
import { collectTwin2dIssues } from '../src/issues'
import { normalizeCanvas } from '../src/normalize'
import { resolveIcoSrc } from '../src/paintText'

// 测试素材基础前缀
const BASE = '/oss/'
// 测试用合法素材 UUID
const ID = '0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8'
// 测试用完整素材引用字符串
const REF = `asset:${ID}`

/** 注册图标与底图两条素材解析回调。 */
function install(): void {
  configureTwin2dAssets({
    resolveIcon: (ref) => assetUrl(BASE, 'icon', ref),
    resolveImage: (ref) => assetUrl(BASE, 'image', ref),
  })
}

/**
 * 提取画布配置求值后的背景图片 CSS 变量值。
 * @param background 画布原始背景值
 */
function backgroundOf(background: string): string {
  const canvas = normalizeCanvas({ background })
  return (
    canvasBackdropStyles(canvas, twin2dImageUrl).background['--t2-bg'] ?? ''
  )
}

afterEach(() => {
  __resetTwin2dAssets()
})

/** 验证图标与底图两类素材引用分别通过各自解析槽处理。 */
describe('两种 kind 各走各的', () => {
  /** 验证图标解析槽使用图标路径前缀。 */
  it('图标那一条拼的是图标前缀', () => {
    install()

    expect(twin2dIconUrl(REF)).toBe(`${BASE}icons/${ID}`)
  })

  /** 验证底图解析槽使用图片路径前缀。 */
  it('底图那一条拼的是图片前缀', () => {
    install()

    expect(twin2dImageUrl(REF)).toBe(`${BASE}images/${ID}`)
  })

  /** 验证同一素材引用在两类解析槽产出不同地址。 */
  it('同一个引用经两条解析出来的地址不一样', () => {
    install()

    expect(twin2dIconUrl(REF)).not.toBe(twin2dImageUrl(REF))
  })

  /** 验证图标图元引用默认通过图标解析槽求值。 */
  it('图元的 asset 档缺省走图标那一条', () => {
    install()

    expect(resolveIcoSrc({ kind: 'asset', ref: REF })).toEqual({
      kind: 'asset',
      url: `${BASE}icons/${ID}`,
    })
  })

  /** 验证画布背景引用通过图片解析槽求值。 */
  it('画布底图走的是图片那一条', () => {
    install()

    expect(backgroundOf(REF)).toContain(`url("${BASE}images/${ID}")`)
  })

  /** 验证非法素材引用在两类解析槽均返回空串。 */
  it('引用形状不对时两条都回空串', () => {
    install()

    expect(twin2dIconUrl('asset:not-a-uuid')).toBe('')
    expect(twin2dImageUrl('/oss/plant.png')).toBe('')
  })
})

/** 验证未注入素材解析回调时的空值兜底与状态查询。 */
describe('未注入那一档', () => {
  /** 验证未注入时两条解析函数均返回空串。 */
  it('两条都回空串，不凭空造一条必然 404 的地址', () => {
    expect(twin2dIconUrl(REF)).toBe('')
    expect(twin2dImageUrl(REF)).toBe('')
  })

  /** 验证未注入时图标图元解析为空档。 */
  it('图元的 asset 档落成空档，不留一个空 src', () => {
    expect(resolveIcoSrc({ kind: 'asset', ref: REF })).toEqual({ kind: 'none' })
  })

  /** 验证未注入时画布底图不生成背景声明。 */
  it('画布底图那一层一条声明都不产', () => {
    expect(backgroundOf(REF)).toBe('')
  })

  /** 验证重置注入后两条解析函数退回空串。 */
  it('摘掉注入之后退回空串', () => {
    install()
    __resetTwin2dAssets()

    expect(twin2dIconUrl(REF)).toBe('')
    expect(twin2dImageUrl(REF)).toBe('')
  })

  /** 验证配置状态查询能正确反映注入前后变化。 */
  it('「装没装」问得出来', () => {
    expect(twin2dAssetsConfigured()).toBe(false)

    install()

    expect(twin2dAssetsConfigured()).toBe(true)
  })

  /** 验证重置注入后配置状态恢复为未配置。 */
  it('摘掉之后又变回没装', () => {
    install()
    __resetTwin2dAssets()

    expect(twin2dAssetsConfigured()).toBe(false)
  })
})

/** 验证诊断接口对不存在内置图标引用的报告行为。 */
describe('图标为什么没了要有人说', () => {
  /** 验证悬空 sprite 引用会触发带路径的诊断项。 */
  it('内置图标集里没有这枚 sprite 时诊断面点名', () => {
    const raw = {
      styles: [
        {
          id: 'st',
          prims: [
            { id: 'p1', kind: 'ico', src: { kind: 'sprite', id: 'ghost' } },
          ],
        },
      ],
    }

    const issues = collectTwin2dIssues(raw).filter(
      (issue) => issue.code === 'dangling-sprite',
    )

    expect(issues).toHaveLength(1)
    expect(issues[0]?.at).toBe('styles[0].prims[0].src.id')
    expect(issues[0]?.message).toContain('无法显示该图标')
  })
})
