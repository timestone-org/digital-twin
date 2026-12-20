/**
 * @fileoverview 2D 孪生配置诊断、加载丢弃项与素材装配缺口检测的单元测试。
 */
import {
  __resetTwin2dAssets,
  configureTwin2dAssets,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import { afterEach, describe, expect, it } from 'vitest'

import {
  TWIN_2D_ASSETS_UNWIRED,
  twin2dLoadDrops,
  twin2dScan,
  twin2dSetupIssues,
} from '@/pages/Twin2dEditor/scripts/twin2dIssues'

// 含非法节点的原始测试配置
const RAW = {
  canvas: { width: 400, height: 200 },
  nodes: [
    { id: 'n1', styleId: 'heat-exchanger', x: 10, y: 10 },
    { styleId: 'heat-exchanger', x: 40, y: 40 },
  ],
}

/**
 * 提取配置扫描结果中的所有问题码。
 * @param config 待扫描的原始或归一化配置
 */
function codesOf(config: unknown): string[] {
  return twin2dScan(config).issues.map((issue) => issue.code)
}

afterEach(() => {
  __resetTwin2dAssets()
})

/** 验证配置诊断基于原始配置及预置样式库识别问题。 */
describe('诊断吃的是原始那一份', () => {
  /** 验证原始配置中缺少 ID 的节点会被识别为丢弃问题。 */
  it('被归一化整条丢掉的节点查得出来', () => {
    expect(codesOf(RAW)).toContain('dropped-node')
  })

  /** 验证传入归一化结果时无法检出已被丢弃的节点。 */
  it('递归一化结果进来的话，那一族一条都不剩', () => {
    expect(codesOf(normalizeTwin2dConfig(RAW))).not.toContain('dropped-node')
  })

  /** 验证预置样式库中的样式 ID 不会被误报为悬空样式。 */
  it('预置库里的样式算「认识」，不报成悬空', () => {
    expect(codesOf(RAW)).not.toContain('dangling-style')
  })

  /** 验证不存在于预置库中的样式 ID 会报告悬空样式问题。 */
  it('预置库里也没有的样式才报悬空', () => {
    expect(codesOf({ nodes: [{ id: 'n1', styleId: 'nope' }] })).toContain(
      'dangling-style',
    )
  })

  /** 验证扫描结果同步返回归一化后的 live 配置。 */
  it('归一化结果一并交出来，跳转时按它核对下标', () => {
    expect(twin2dScan(RAW).live.nodes.map((node) => node.id)).toEqual(['n1'])
  })
})

/** 验证素材解析装配状态检查独立于配置问题。 */
describe('装配那一层的缺口', () => {
  /** 验证已配置图标与图片解析器时不报告装配缺口。 */
  it('两条解析都装上了就一条都不报', () => {
    configureTwin2dAssets({ resolveIcon: () => '', resolveImage: () => '' })

    expect(twin2dSetupIssues()).toEqual([])
  })

  /** 验证未配置素材解析器时返回未装配问题码。 */
  it('没装配时点名，而不是让图标与底图悄悄消失', () => {
    expect(twin2dSetupIssues()).toEqual([TWIN_2D_ASSETS_UNWIRED])
  })

  /** 验证装配缺口不会混入配置扫描结果。 */
  it('不混进配置问题里', () => {
    expect(codesOf(RAW)).not.toContain(TWIN_2D_ASSETS_UNWIRED)
  })
})

/** 验证载入丢弃问题过滤函数的输出契约。 */
describe('载入时丢掉的那一族', () => {
  /** 验证原始配置中被丢弃的条目会被逐条返回。 */
  it('原始配置里被整条丢掉的条目逐条报出来', () => {
    expect(twin2dLoadDrops(RAW).map((issue) => issue.code)).toContain(
      'dropped-node',
    )
  })

  /** 验证丢弃项过滤函数不包含悬空样式等引用问题。 */
  it('只报丢弃那一族，引用完整性那一族不重复报', () => {
    const codes = twin2dLoadDrops({
      nodes: [{ id: 'n1', styleId: 'no-such-style' }],
    }).map((issue) => issue.code)

    expect(codes).toEqual([])
  })

  /** 验证未传入配置时返回空列表。 */
  it('节点还没读出来时什么都不报', () => {
    expect(twin2dLoadDrops(undefined)).toEqual([])
  })
})
