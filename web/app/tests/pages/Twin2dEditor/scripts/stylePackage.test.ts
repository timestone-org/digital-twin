/**
 * @fileoverview 验证样式包导出序列化、解析校验、往返一致性与冲突导入策略契约。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_CONFIG_VERSION,
  TWIN_2D_EDGE_PRESETS,
  normalizeEdgeStyles,
  normalizeNodeStyles,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dEdgeStyle, Twin2dNodeStyle } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import type { Twin2dIdFactory } from '@/pages/Twin2dEditor/scripts/nodeOps'
import {
  TWIN_2D_STYLE_PACKAGE_VERSION,
  exportTwin2dStylePackage,
  importTwin2dStyles,
  readTwin2dStylePackage,
  twin2dStylePackageText,
} from '@/pages/Twin2dEditor/scripts/stylePackage'
import type { Twin2dStylePackage } from '@/pages/Twin2dEditor/scripts/stylePackage'

const BUILTIN_NODE = 'circuit-resistor' // 测试用预置节点样式 ID
const BUILTIN_EDGE = 'steam' // 测试用预置连线样式 ID

/** 创建按调用顺序递增并保留前缀的 ID 工厂。 */
function idSeq(): Twin2dIdFactory {
  let seq = 0
  return (prefix) => {
    seq += 1
    return `${prefix}-${seq}`
  }
}

/** 获取预置节点样式，缺失时抛出错误。 */
function builtinNode(): Twin2dNodeStyle {
  const style = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(BUILTIN_NODE)
  if (style === undefined) throw new Error('预置节点样式不在')
  return style
}

/** 获取预置连线样式，缺失时抛出错误。 */
function builtinEdge(): Twin2dEdgeStyle {
  const style = TWIN_2D_EDGE_PRESETS.find((item) => item.id === BUILTIN_EDGE)
  if (style === undefined) throw new Error('预置连线样式不在')
  return style
}

/** 构造自建测试节点样式。 */
function customNode(): Twin2dNodeStyle {
  const [style] = normalizeNodeStyles([
    {
      id: 'custom',
      name: '自建',
      size: { w: 40, h: 20 },
      prims: [{ id: 'p1', kind: 'txt', src: { kind: 'label' } }],
      ports: [{ id: 'A', name: '1' }],
      slots: [{ key: 'power', label: '功率', unit: 'kW' }],
    },
  ])
  if (style === undefined) throw new Error('自建样式没造出来')
  return style
}

/** 构造自建测试连线样式。 */
function customEdge(): Twin2dEdgeStyle {
  const [style] = normalizeEdgeStyles([{ id: 'my-wire', name: '我的线' }])
  if (style === undefined) throw new Error('自建连线样式没造出来')
  return style
}

/** 构造空画布配置。 */
function emptyConfig(): Twin2dConfig {
  return normalizeTwin2dConfig({})
}

/** 构造已包含冲突与非冲突样式的画布配置。 */
function loadedConfig(): Twin2dConfig {
  return normalizeTwin2dConfig({
    styles: [
      { id: '别的', name: '不相干的一份' },
      { id: 'custom', name: '本地那份' },
    ],
    edgeStyles: [{ id: 'my-wire', name: '本地那条' }],
  })
}

/**
 * 解析样式包文本，失败时抛出错误。
 * @param text 样式包 JSON 文本
 */
function readOrThrow(text: string): Twin2dStylePackage {
  const read = readTwin2dStylePackage(text)
  if (!read.ok) throw new Error(read.reason)
  return read.pkg
}

/** 验证样式包导出结构与序列化结果。 */
describe('导出', () => {
  /** 验证导出对象包含版本号与节点、连线样式表。 */
  it('带上本版版本号与两张表', () => {
    const pkg = exportTwin2dStylePackage([customNode()], [customEdge()])

    expect(pkg.version).toBe(TWIN_2D_STYLE_PACKAGE_VERSION)
    expect(pkg.styles).toEqual([customNode()])
    expect(pkg.edgeStyles).toEqual([customEdge()])
  })

  /** 验证样式包版本号与文档版本号一致。 */
  it('版本号与文档版本钉在一起', () => {
    expect(TWIN_2D_STYLE_PACKAGE_VERSION).toBe(TWIN_2D_CONFIG_VERSION)
  })

  /** 验证序列化文本可重新解析出原样式内容。 */
  it('文本是一份能解析的 JSON', () => {
    const text = twin2dStylePackageText(
      exportTwin2dStylePackage([customNode()], []),
    )

    expect(text.startsWith('{')).toBe(true)
    expect(readOrThrow(text).styles).toEqual([customNode()])
  })
})

/** 验证样式包解析校验与容错统计。 */
describe('读一份包', () => {
  /** 验证非法 JSON 与非对象根节点会被拒绝。 */
  it('不是 JSON 对象就说清楚', () => {
    const broken = readTwin2dStylePackage('{ 不是 JSON')
    const list = readTwin2dStylePackage('[]')

    expect(broken.ok).toBe(false)
    expect(list.ok).toBe(false)
  })

  /** 验证缺少版本号字段时拒绝解析。 */
  it('没写版本号就拒绝', () => {
    const read = readTwin2dStylePackage(JSON.stringify({ styles: [] }))

    expect(read.ok).toBe(false)
    expect(read.ok ? '' : read.reason).toContain('版本号')
  })

  /** 验证非正整数版本号会被拒绝。 */
  it('版本号不是正整数也拒绝', () => {
    const half = readTwin2dStylePackage(
      JSON.stringify({ version: 1.5, styles: [] }),
    )
    const zero = readTwin2dStylePackage(
      JSON.stringify({ version: 0, styles: [] }),
    )

    expect(half.ok).toBe(false)
    expect(zero.ok).toBe(false)
  })

  /** 验证高于当前版本的样式包被拒绝并提示双方版本号。 */
  it('比本版新的包拒绝并把两个版本号都说出来', () => {
    const ahead = TWIN_2D_STYLE_PACKAGE_VERSION + 1
    const read = readTwin2dStylePackage(
      JSON.stringify({ version: ahead, styles: [] }),
    )

    expect(read.ok).toBe(false)
    expect(read.ok ? '' : read.reason).toContain(String(ahead))
    expect(read.ok ? '' : read.reason).toContain(
      String(TWIN_2D_STYLE_PACKAGE_VERSION),
    )
  })

  /** 验证缺失 styles 与 edgeStyles 字段时拒绝解析。 */
  it('两张表一张都没有就拒绝：多半是拿错了文件', () => {
    const read = readTwin2dStylePackage(
      JSON.stringify({ version: TWIN_2D_STYLE_PACKAGE_VERSION, nodes: [] }),
    )

    expect(read.ok).toBe(false)
    expect(read.ok ? '' : read.reason).toContain('styles')
  })

  /** 验证仅包含连线样式表的样式包可正常读取。 */
  it('只带连线样式那一张表也读得下', () => {
    const pkg = readOrThrow(
      JSON.stringify({
        version: TWIN_2D_STYLE_PACKAGE_VERSION,
        edgeStyles: [customEdge()],
      }),
    )

    expect(pkg.styles).toEqual([])
    expect(pkg.edgeStyles).toEqual([customEdge()])
  })

  /** 验证解析结果准确统计被归一化丢弃的条目数。 */
  it('归一化没收下的条目要数出来', () => {
    const read = readTwin2dStylePackage(
      JSON.stringify({
        version: TWIN_2D_STYLE_PACKAGE_VERSION,
        styles: [{ name: '没有 id' }, { id: 'x' }, { id: 'x' }],
        edgeStyles: [{ id: 'y' }],
      }),
    )

    expect(read.ok ? read.dropped : -1).toBe(2)
    expect(read.ok ? read.pkg.styles.length : -1).toBe(1)
  })

  /** 验证旧版本样式包可被读取并升级为当前版本归一化结果。 */
  it('比本版旧的包照收，内容按本版归一化', () => {
    const read = readTwin2dStylePackage(
      JSON.stringify({ version: 1, styles: [{ id: 'x' }] }),
    )

    expect(read.ok).toBe(true)
    expect(read.ok ? read.pkg.version : 0).toBe(TWIN_2D_STYLE_PACKAGE_VERSION)
  })
})

/** 验证样式包导出再导入的往返一致性。 */
describe('往返一致', () => {
  /** 验证导出的样式包重新导入后内容与原样式完全一致。 */
  it('导出再导入，样式与原样式逐字相同', () => {
    const styles = [builtinNode(), customNode()]
    const edgeStyles = [builtinEdge(), customEdge()]
    const text = twin2dStylePackageText(
      exportTwin2dStylePackage(styles, edgeStyles),
    )
    const result = importTwin2dStyles(
      emptyConfig(),
      readOrThrow(text),
      'rename',
      idSeq(),
    )

    expect(result.config.styles).toEqual(styles)
    expect(result.config.edgeStyles).toEqual(edgeStyles)
    expect(result.styles.renamed).toEqual([])
  })

  /** 验证导入结果再次归一化保持幂等。 */
  it('导入之后再归一化不变形', () => {
    const text = twin2dStylePackageText(
      exportTwin2dStylePackage([builtinNode()], [builtinEdge()]),
    )
    const result = importTwin2dStyles(emptyConfig(), readOrThrow(text))

    expect(normalizeTwin2dConfig(result.config)).toEqual(result.config)
  })
})

/** 验证不同冲突策略下的样式导入行为。 */
describe('导入', () => {
  /** 构造与本地配置存在 ID 冲突的测试样式包。 */
  function clashing(): Twin2dStylePackage {
    return exportTwin2dStylePackage([customNode()], [customEdge()])
  }

  /** 验证无冲突样式追加导入并报告新增 ID。 */
  it('不撞就追加，并把落地的 id 报出来', () => {
    const pkg = exportTwin2dStylePackage([builtinNode()], [])
    const result = importTwin2dStyles(loadedConfig(), pkg, 'rename', idSeq())

    expect(result.config.styles.map((style) => style.id)).toEqual([
      '别的',
      'custom',
      BUILTIN_NODE,
    ])
    expect(result.styles.added).toEqual([BUILTIN_NODE])
    expect(result.styles.renamed).toEqual([])
  })

  /** 验证重命名策略在冲突时保留本地样式并生成新 ID 追加。 */
  it('撞了默认改名并存：新 id 以原 id 打头，本地那份纹丝不动', () => {
    const config = loadedConfig()
    const result = importTwin2dStyles(config, clashing(), 'rename', idSeq())

    expect(result.config.styles.map((style) => style.id)).toEqual([
      '别的',
      'custom',
      'custom-1',
    ])
    expect(result.config.styles.at(1)).toBe(config.styles.at(1))
    expect(result.styles.renamed).toEqual([{ from: 'custom', to: 'custom-1' }])
    expect(result.styles.added).toEqual(['custom-1'])
  })

  /** 验证重命名导入的样式仅变更 ID 而其余内容一致。 */
  it('改名的那份除了 id 与包里的逐字相同', () => {
    const result = importTwin2dStyles(
      loadedConfig(),
      clashing(),
      'rename',
      idSeq(),
    )

    expect(result.config.styles.at(2)).toEqual({
      ...customNode(),
      id: 'custom-1',
    })
  })

  /** 验证覆盖策略在原位置替换本地冲突样式。 */
  it('选覆盖就就地换掉，位置不变', () => {
    const result = importTwin2dStyles(
      loadedConfig(),
      clashing(),
      'overwrite',
      idSeq(),
    )

    expect(result.config.styles.map((style) => style.id)).toEqual([
      '别的',
      'custom',
    ])
    expect(result.config.styles.at(1)?.name).toBe('自建')
    expect(result.config.styles.at(0)?.name).toBe('不相干的一份')
    expect(result.styles.overwritten).toEqual(['custom'])
    expect(result.styles.added).toEqual([])
  })

  /** 验证跳过策略保留本地样式并返回原配置引用。 */
  it('选跳过就把本地那份留着', () => {
    const config = loadedConfig()
    const result = importTwin2dStyles(config, clashing(), 'skip', idSeq())

    expect(result.config).toBe(config)
    expect(result.config.styles.at(1)?.name).toBe('本地那份')
    expect(result.styles.skipped).toEqual(['custom'])
    expect(result.edgeStyles.skipped).toEqual(['my-wire'])
  })

  /** 验证连线样式遵循相同的冲突导入策略。 */
  it('连线样式走同一套三档', () => {
    const config = loadedConfig()
    const renamed = importTwin2dStyles(config, clashing(), 'rename', idSeq())
    const overwritten = importTwin2dStyles(config, clashing(), 'overwrite')

    expect(renamed.config.edgeStyles.map((style) => style.id)).toEqual([
      'my-wire',
      'my-wire-2',
    ])
    expect(renamed.edgeStyles.renamed).toEqual([
      { from: 'my-wire', to: 'my-wire-2' },
    ])
    expect(overwritten.config.edgeStyles.at(0)?.name).toBe('我的线')
  })

  /** 验证导入空样式包返回原配置引用。 */
  it('空包原样返回入参那份配置', () => {
    const config = loadedConfig()
    const result = importTwin2dStyles(config, exportTwin2dStylePackage([], []))

    expect(result.config).toBe(config)
    expect(result.styles.added).toEqual([])
  })
})
