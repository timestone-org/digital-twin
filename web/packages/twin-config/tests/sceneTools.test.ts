/** @fileoverview 场景工具纯逻辑测试，覆盖图例、截图命名、剖切、搜索与测距。 */
import { describe, expect, it } from 'vitest'

import { flowKindColor } from '../src/flowColors'
import { normalizeTwinConfig } from '../src/normalize'
import {
  clipPlaneFor,
  collectSceneLegend,
  formatMeasureDistance,
  measureDistance,
  measuredThreshold,
  screenshotFileName,
  screenshotStamp,
  searchSceneEntities,
} from '../src/sceneTools'
import type { TwinFlowLink, TwinPart } from '../src/types'

/**
 * 根据能流类型列表构造测试能流数组。
 *
 * @param kinds 能流类型名称列表。
 */
function flowsOf(...kinds: string[]): TwinFlowLink[] {
  return normalizeTwinConfig({
    flows: kinds.map((kind, index) => ({ id: `f${index}`, kind })),
  }).flows
}

/** 能流颜色图例生成测试。 */
describe('颜色图例', () => {
  /** 验证相同能流种类在图例中去重。 */
  it('每个种类只列一次——十条能流共用一套种类是常态', () => {
    const legend = collectSceneLegend(flowsOf('water', 'water', 'steam'), [])

    expect(legend.map((item) => item.label)).toEqual(['水', '蒸汽'])
  })

  /** 验证已知种类与别名映射中文名称且未知种类保留原文。 */
  it('认得的种类显示中文名，旧别名也认得，不认识的原样显示', () => {
    const legend = collectSceneLegend(flowsOf('electricity', '冷却水'), [])

    expect(legend.map((item) => item.label)).toEqual(['电', '冷却水'])
    expect(collectSceneLegend(flowsOf('Power'), [])[0]?.label).toBe('电')
  })

  /** 验证空白能流种类不进入图例。 */
  it('没写种类的流不进图例', () => {
    expect(collectSceneLegend(flowsOf('', '  '), [])).toEqual([])
  })

  /** 验证图例颜色与能流色表保持一致。 */
  it('颜色取自与渲染层共用的那份色表', () => {
    const legend = collectSceneLegend(flowsOf('water'), [])

    expect(legend[0]?.color).toBe(flowKindColor('water'))
  })

  /** 验证已知能流种类返回对应主题变量名。 */
  it('认得的种类给出主题 token，供渲染侧优先取用', () => {
    const legend = collectSceneLegend(flowsOf('steam'), [])

    expect(legend[0]?.token).toBe('--flow-steam')
  })

  /** 验证含空格种类名不生成主题变量名。 */
  it('种类名带空格时拼不出合法变量名，token 给 null', () => {
    const legend = collectSceneLegend(flowsOf('冷 却 水'), [])

    expect(legend[0]?.token).toBeNull()
  })
})

/** 部件染色图例生成测试。 */
describe('部件染色的图例', () => {
  /**
   * 根据染色配置列表构造测试部件数组。
   *
   * @param tints 原始染色规则列表。
   */
  function partsOf(...tints: unknown[]): TwinPart[] {
    return normalizeTwinConfig({
      parts: tints.map((tint, index) => ({ id: `p${index}`, tint })),
    }).parts
  }

  /** 验证缺省说明文本的档位自动生成条件描述。 */
  it('没写说明的档位按命中条件拼一句', () => {
    const legend = collectSceneLegend(
      [],
      partsOf({
        stops: [
          { id: 'a', match: 'range', from: 80, color: '#ff0000' },
          {
            id: 'b',
            match: 'equals',
            equals: '0',
            color: '#888888',
            label: '停机',
          },
        ],
      }),
    )

    expect(legend.map((item) => item.label)).toEqual(['≥ 80', '停机'])
    expect(legend.every((item) => item.group === '部件染色')).toBe(true)
  })

  /** 验证同含义且同色的档位图例去重。 */
  it('同含义同色只列一次', () => {
    const rule = {
      stops: [{ id: 'a', match: 'equals', equals: '1', color: '#00ff00' }],
    }
    const legend = collectSceneLegend([], partsOf(rule, rule))

    expect(legend).toHaveLength(1)
  })

  /** 验证无颜色档位不出现在图例中。 */
  it('没配颜色的档位不进图例——它本来就不染色', () => {
    const legend = collectSceneLegend(
      [],
      partsOf({ stops: [{ id: 'a', match: 'range', label: '任意' }] }),
    )

    expect(legend).toEqual([])
  })

  /** 验证未配置染色规则的部件不生成图例项。 */
  it('没配染色的部件不出现', () => {
    expect(collectSceneLegend([], partsOf(undefined))).toEqual([])
  })

  /** 验证渐变染色生成上下端两项图例。 */
  it('渐变列出两端，标签就是区间的上下端', () => {
    const legend = collectSceneLegend(
      [],
      partsOf({
        mode: 'gradient',
        gradient: { min: 20, max: 90, from: '#00ff00', to: '#ff0000' },
      }),
    )

    expect(legend.map((item) => item.label)).toEqual(['20', '90'])
    expect(legend.map((item) => item.color)).toEqual(['#00ff00', '#ff0000'])
  })

  /** 验证主题变量档位保留变量名且不推测色值。 */
  it('token 档给出 token，色块本身留空不猜色', () => {
    const legend = collectSceneLegend(
      [],
      partsOf({
        stops: [
          { id: 'a', match: 'equals', equals: '1', color: '--state-danger' },
        ],
      }),
    )

    expect(legend[0]).toMatchObject({
      token: '--state-danger',
      color: 'transparent',
    })
  })

  /** 验证能流图例排在部件染色图例之前。 */
  it('能流在前、部件染色在后，两组不混排', () => {
    const legend = collectSceneLegend(
      flowsOf('water'),
      partsOf({
        stops: [{ id: 'a', match: 'equals', equals: '1', color: '#00ff00' }],
      }),
    )

    expect(legend.map((item) => item.group)).toEqual(['能量流', '部件染色'])
  })
})

/** 截图文件名与时间戳格式化测试。 */
describe('截图文件名', () => {
  /** 验证标题中的路径分隔符被替换为短横线。 */
  it('标题里的路径字符换成横线，别落到别的目录去', () => {
    expect(screenshotFileName('一号/车间', '20260804-123456')).toBe(
      '一号-车间-20260804-123456.png',
    )
  })

  /** 验证空白标题使用默认文件名前缀。 */
  it('标题为空时回退，不产出以横线开头的裸时间戳', () => {
    expect(screenshotFileName('   ', '20260804-123456')).toBe(
      'twin-scene-20260804-123456.png',
    )
  })

  /** 验证文件名去除标题首尾多余短横线。 */
  it('首尾的横线削掉', () => {
    expect(screenshotFileName('  //厂区//  ', '1')).toBe('厂区-1.png')
  })

  /** 验证过长标题被截断以限制文件名长度。 */
  it('过长的标题截断', () => {
    const name = screenshotFileName('长'.repeat(200), '1')

    expect(name.length).toBeLessThan(80)
  })

  /** 验证时间戳格式化去除冒号与毫秒。 */
  it('时间戳去掉冒号与毫秒', () => {
    expect(screenshotStamp('2026-08-04T12:34:56.789Z')).toBe('20260804-123456')
  })

  /** 验证非法时间字符串回退为 unknown。 */
  it('时刻串对不上格式时给 unknown，不拼出半个文件名', () => {
    expect(screenshotStamp('昨天')).toBe('unknown')
  })
})

/** 剖切平面计算测试。 */
describe('剖切平面', () => {
  /** 验证关闭剖切时返回空值。 */
  it('不剖切时给 null', () => {
    expect(clipPlaneFor('none', 0.5, 0, 10)).toBeNull()
  })

  /** 验证退化或无效包围盒返回空值。 */
  it('包围盒退化时给 null，不切出一个空模型', () => {
    expect(clipPlaneFor('x', 0.5, 5, 5)).toBeNull()
    expect(clipPlaneFor('x', 0.5, 10, 5)).toBeNull()
    expect(clipPlaneFor('x', 0.5, Number.NaN, 5)).toBeNull()
  })

  /** 验证归一化位置映射到包围盒边界之间。 */
  it('归一化位置落在包围盒里：0 是下界、1 是上界', () => {
    expect(clipPlaneFor('y', 0, -4, 6)?.constant).toBe(-4)
    expect(clipPlaneFor('y', 1, -4, 6)?.constant).toBe(6)
    expect(clipPlaneFor('y', 0.5, -4, 6)?.constant).toBe(1)
  })

  /** 验证越界与非有限位置被夹取或归中。 */
  it('位置超界自动夹取，不把切面甩到模型外面', () => {
    expect(clipPlaneFor('z', 5, 0, 10)?.constant).toBe(10)
    expect(clipPlaneFor('z', -3, 0, 10)?.constant).toBe(0)
    expect(clipPlaneFor('z', Number.NaN, 0, 10)?.constant).toBe(5)
  })

  /** 验证各坐标轴返回对应的负单位法向量。 */
  it('三个轴各自取自己的负法向', () => {
    expect(clipPlaneFor('x', 0.5, 0, 2)?.normal).toEqual([-1, 0, 0])
    expect(clipPlaneFor('y', 0.5, 0, 2)?.normal).toEqual([0, -1, 0])
    expect(clipPlaneFor('z', 0.5, 0, 2)?.normal).toEqual([0, 0, -1])
  })
})

/** 场景实体搜索与排序测试。 */
describe('场景内搜索', () => {
  const parts: TwinPart[] = normalizeTwinConfig({
    parts: [
      { id: 'p1', name: 'Pump', nodes: ['pump-01'] },
      { id: 'p2', name: 'Pump_Assembly_Housing', nodes: ['pump-02'] },
      { id: 'p3', name: '风机', nodes: ['fan'] },
    ],
  }).parts
  const source = { parts, namedNodes: ['pump-01', 'valve'] }

  /** 验证空白关键词返回空结果。 */
  it('空搜索词给空结果，不把整份清单倒出来', () => {
    expect(searchSceneEntities('   ', source)).toEqual({ hits: [], total: 0 })
  })

  /** 验证前缀匹配优先于子串匹配排序。 */
  it('前缀命中排在子串命中前面', () => {
    const { hits } = searchSceneEntities('pump', source)

    expect(hits[0]?.label).toBe('Pump')
  })

  /** 验证同档同长结果按码点稳定排序。 */
  it('同档同长时按码点排，与机器的 locale 无关', () => {
    const { hits } = searchSceneEntities('x', {
      parts: [],
      namedNodes: ['ax', 'Bx', '甲x'],
    })

    expect(hits.map((hit) => hit.label)).toEqual(['Bx', 'ax', '甲x'])
  })

  /** 验证同匹配档位下较短名称排在前面。 */
  it('同档里名字更短的更相关', () => {
    const { hits } = searchSceneEntities('pump', source)
    const labels = hits.map((hit) => hit.label)

    expect(labels.indexOf('Pump')).toBeLessThan(
      labels.indexOf('Pump_Assembly_Housing'),
    )
  })

  /** 验证搜索匹配忽略英文字母大小写。 */
  it('大小写不敏感', () => {
    expect(searchSceneEntities('PUMP', source).total).toBeGreaterThan(0)
  })

  /** 验证部件与节点均可被检索并附带定位节点名。 */
  it('两类实体都搜得到，且各自带上定位用的节点名', () => {
    const kinds = new Set(
      searchSceneEntities('p', source).hits.map((hit) => hit.kind),
    )

    expect(kinds.has('part')).toBe(true)
    expect(kinds.has('node')).toBe(true)
    expect(searchSceneEntities('风机', source).hits[0]?.nodes).toEqual(['fan'])
  })

  /** 验证结果截断时总数仍反映完整命中数。 */
  it('截断时 total 仍是命中总数', () => {
    const result = searchSceneEntities('pump', source, 1)

    expect(result.hits).toHaveLength(1)
    expect(result.total).toBeGreaterThan(1)
  })

  /** 验证无匹配项时返回零总数。 */
  it('一条都没命中时给空结果', () => {
    expect(searchSceneEntities('不存在的东西', source).total).toBe(0)
  })
})

/** 两点三维测距与格式化测试。 */
describe('两点测距', () => {
  /** 验证返回两点间三维欧氏距离。 */
  it('算的是三维直线距离', () => {
    expect(measureDistance([0, 0, 0], [3, 4, 0])).toBe(5)
  })

  /** 验证任一端点缺失时返回非数值。 */
  it('少一个点时给 NaN，调用方按测不出处理', () => {
    expect(measureDistance(null, [1, 1, 1])).toBeNaN()
    expect(measureDistance([1, 1, 1], null)).toBeNaN()
  })

  /** 验证坐标含非有限数值时返回非数值。 */
  it('坐标里有非有限值时给 NaN', () => {
    expect(measureDistance([0, 0, 0], [Number.NaN, 1, 1])).toBeNaN()
    expect(
      measureDistance([0, 0, 0], [Number.POSITIVE_INFINITY, 1, 1]),
    ).toBeNaN()
  })

  /** 验证距离展示文本不附加物理单位。 */
  it('展示文本不带单位', () => {
    expect(formatMeasureDistance(12.345)).not.toContain('m')
  })

  /** 验证按距离量级动态选择小数位数。 */
  it('按量级选小数位：大的取整、小的保留三位', () => {
    expect(formatMeasureDistance(123.456)).toBe('123')
    expect(formatMeasureDistance(12.345)).toBe('12.35')
    expect(formatMeasureDistance(0.5034)).toBe('0.503')
  })

  /** 验证格式化结果去除末尾无效零。 */
  it('末尾的零削掉', () => {
    expect(formatMeasureDistance(2.5)).toBe('2.5')
    expect(formatMeasureDistance(2)).toBe('2')
  })

  /** 验证无效或负数距离显示占位符。 */
  it('测不出时给一个破折号，而不是 NaN 上屏', () => {
    expect(formatMeasureDistance(Number.NaN)).toBe('—')
    expect(formatMeasureDistance(-1)).toBe('—')
  })
})

/** 测量距离转阈值数值测试。 */
describe('量出来的距离取成阈值', () => {
  /** 验证阈值舍入精度与展示文本一致。 */
  it('小数位与展示文本同一套口径', () => {
    expect(measuredThreshold(12.345678)).toBe(12.35)
    expect(measuredThreshold(0.503412)).toBe(0.503)
    expect(measuredThreshold(123.456)).toBe(123)
  })

  /** 验证返回结果为数值类型。 */
  it('给的是数不是串，直接填得进数字框', () => {
    expect(typeof measuredThreshold(2.5)).toBe('number')
  })

  /** 验证无效或负数距离返回空值。 */
  it('量不出时给 null，不给 NaN——NaN 填进阈值会让规则整条静默失效', () => {
    expect(measuredThreshold(Number.NaN)).toBeNull()
    expect(measuredThreshold(-1)).toBeNull()
    expect(measuredThreshold(Number.POSITIVE_INFINITY)).toBeNull()
  })
})
