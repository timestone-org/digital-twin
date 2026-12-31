/** @fileoverview 大屏实体、节点、绑定与时间范围的线形数据双向映射契约测试。 */
import { describe, expect, it } from 'vitest'

import { TransportError } from '@/api/client'
import { toLayoutInput } from '@/features/dashboard/editorDoc'
import { createBindingReader } from '@/runtime/bindingReader'
import {
  fromBindingDetail,
  toBindingDetail,
  fromComputeSpec,
  fromHistoryRange,
  fromTransform,
  toBinding,
  toDashboard,
  toDashboardSummary,
  toHistoryRange,
  toNode,
  toProject,
  type BindingWire,
  type DashboardWire,
  type NodeWire,
} from '@/api/dashboardWire'

/**
 * 构造示例绑定线形对象。
 * @param over 需要覆盖的字段
 */
function bindingWire(over: Partial<BindingWire> = {}): BindingWire {
  return {
    id: 'b1',
    node_id: 'n1',
    field_key: 'value',
    source_kind: 'static',
    node_key: null,
    static_value_json: 42,
    compute_json: null,
    detail_json: null,
    transform_json: null,
    created_at: '2026-08-14T00:00:00Z',
    updated_at: '2026-08-14T00:00:00Z',
    ...over,
  }
}

/**
 * 构造示例节点线形对象。
 * @param over 需要覆盖的字段
 */
function nodeWire(over: Partial<NodeWire> = {}): NodeWire {
  return {
    id: 'n1',
    dashboard_id: 'db1',
    parent_id: null,
    client_key: null,
    module_type: 'demo',
    x: 1,
    y: 2,
    w: 3,
    h: 4,
    z_index: 5,
    is_visible: true,
    config_json: { title: '标题' },
    created_at: '',
    updated_at: '',
    bindings: [bindingWire()],
    ...over,
  }
}

/**
 * 构造示例大屏线形对象。
 * @param over 需要覆盖的字段
 */
function dashboardWire(over: Partial<DashboardWire> = {}): DashboardWire {
  return {
    id: 'db1',
    project_id: 'p1',
    name: '总览',
    description: null,
    design_width: 1920,
    design_height: 1080,
    row_version: 3,
    schema_version: 1,
    is_public: false,
    node_count: 1,
    created_at: '',
    updated_at: '',
    theme_json: { accent: '#101010' },
    chrome_json: {},
    nodes: [nodeWire()],
    ...over,
  }
}

/** 验证绑定数据从线形结构到内存结构的映射规则。 */
describe('绑定', () => {
  /** 验证绑定字段转换为小驼峰并保留静态取值。 */
  it('字段名转成 camelCase，取值原样带过来', () => {
    expect(toBinding(bindingWire())).toMatchObject({
      id: 'b1',
      nodeId: 'n1',
      fieldKey: 'value',
      sourceKind: 'static',
      staticValueJson: 42,
    })
  })

  /** 验证无法识别的绑定来源抛出传输错误。 */
  it('认不出的来源当场抛——出现第五种值意味着两侧的清单漂了', () => {
    expect(() => toBinding(bindingWire({ source_kind: 'opuca' }))).toThrow(
      TransportError,
    )
  })

  /** 验证无法识别的派生运算符映射为空值。 */
  it('派生规格的运算符认不出时给 null，由求值层说清为什么', () => {
    expect(
      toBinding(
        bindingWire({
          source_kind: 'computed',
          compute_json: { op: 'nope', inputs: ['a'] },
        }),
      ).computeJson,
    ).toBeNull()
  })

  /** 验证派生规格仅在存在精度配置时保留该字段。 */
  it('派生规格带小数位时保留，不带就不写这个键', () => {
    const withPrecision = toBinding(
      bindingWire({
        source_kind: 'computed',
        compute_json: { op: 'avg', inputs: ['a', 'b'], precision: 2 },
      }),
    )
    const without = toBinding(
      bindingWire({
        source_kind: 'computed',
        compute_json: { op: 'avg', inputs: ['a'] },
      }),
    )

    expect(withPrecision.computeJson).toEqual({
      op: 'avg',
      inputs: ['a', 'b'],
      precision: 2,
    })
    expect(without.computeJson?.precision).toBeUndefined()
  })

  /** 验证派生规格输入列表仅保留字符串并在非法时置空。 */
  it('派生规格的 inputs 只留字符串，整个不是数组时给空', () => {
    expect(
      toBinding(
        bindingWire({
          source_kind: 'computed',
          compute_json: { op: 'sum', inputs: ['a', 7, null] },
        }),
      ).computeJson?.inputs,
    ).toEqual(['a'])

    expect(
      toBinding(
        bindingWire({
          source_kind: 'computed',
          compute_json: { op: 'sum', inputs: 'a' },
        }),
      ).computeJson?.inputs,
    ).toEqual([])
  })

  /** 验证定值变换字段仅保留有限数值并将异常值置空。 */
  it('定值变换的三项逐个窄化成有限数，脏值给 null', () => {
    expect(
      toBinding(
        bindingWire({
          transform_json: { scale: 2, offset: 'oops', round: 1 },
        }),
      ).transformJson,
    ).toEqual({ scale: 2, offset: null, round: 1 })
  })

  /** 验证历史取数说明按节点标识键解析且缺失时返回空值。 */
  it('历史取数说明按 snake_case 的 node_key 读，缺了就给 null', () => {
    expect(
      toBinding(
        bindingWire({
          source_kind: 'archive',
          detail_json: { node_key: 's1:t1', range: { last_window: '1h' } },
        }),
      ).detailJson,
    ).toEqual({ nodeKey: 's1:t1', range: { lastWindow: '1h' } })

    expect(
      toBinding(
        bindingWire({ source_kind: 'archive', detail_json: { range: {} } }),
      ).detailJson,
    ).toBeNull()
  })
})

/** 验证历史时间范围与取数说明的双向映射规则。 */
describe('时间范围', () => {
  /** 验证时间范围各字段映射并省略缺失项。 */
  it('四种边界逐项窄化，缺席的键不写进对象', () => {
    expect(
      toHistoryRange({
        from_ms: 1,
        to_ms: 2,
        last_window: '7d',
        limit: 100,
      }),
    ).toEqual({ fromMs: 1, toMs: 2, lastWindow: '7d', limit: 100 })
    expect(toHistoryRange({})).toEqual({})
    expect(toHistoryRange('nope')).toEqual({})
  })

  /** 验证空字符串相对窗口按未配置处理。 */
  it('空的相对窗按没给处理', () => {
    expect(toHistoryRange({ last_window: '' })).toEqual({})
  })

  /** 验证时间范围写回线形时仅输出已提供字段。 */
  it('写回线形时同样只写给了的键', () => {
    expect(fromHistoryRange({ lastWindow: '1h' })).toEqual({
      last_window: '1h',
    })
    expect(fromHistoryRange({ fromMs: 1, toMs: 2, limit: 3 })).toEqual({
      from_ms: 1,
      to_ms: 2,
      limit: 3,
    })
  })

  /** 验证点位历史取数说明序列化为蛇形键名。 */
  it('点位历史的取数说明写回去时键是 snake_case', () => {
    expect(
      fromBindingDetail({ nodeKey: 's1:t1', range: { lastWindow: '1h' } }),
    ).toEqual({ node_key: 's1:t1', range: { last_window: '1h' } })
  })

  /** 验证台账取数说明序列化使用台账键名。 */
  it('台账的取数说明写出的是 dataset_key，不是 node_key', () => {
    expect(
      fromBindingDetail({
        datasetKey: 'ds:energy_log:进水量',
        range: { lastWindow: '1h' },
      }),
    ).toEqual({
      dataset_key: 'ds:energy_log:进水量',
      range: { last_window: '1h' },
    })
  })

  /** 验证分桶宽度参数在双向转换后保持不变。 */
  it('分桶的桶宽存进去再读回来不丢', () => {
    const detail = {
      nodeKey: 's1:t1',
      range: { lastWindow: '24h' },
      interval: '15m',
    }

    const wire = fromBindingDetail(detail)

    expect(wire.interval).toBe('15m')
    expect(toBindingDetail(wire)).toEqual(detail)
  })

  /** 验证分桶聚合档位在双向转换后保持不变。 */
  it('分桶的聚合档存进去再读回来不丢', () => {
    const detail = {
      nodeKey: 's1:kwh',
      range: { lastWindow: '7d' },
      aggregate: 'max' as const,
    }

    const wire = fromBindingDetail(detail)

    expect(wire.aggregate).toBe('max')
    expect(toBindingDetail(wire)).toEqual(detail)
  })

  /** 验证日界对齐时区参数在双向转换后保持不变。 */
  it('日界对齐的时区存进去再读回来不丢', () => {
    const detail = {
      nodeKey: 's1:t1',
      range: { lastWindow: '365d' },
      timezone: 'Asia/Shanghai',
    }

    const wire = fromBindingDetail(detail)

    expect(wire.timezone).toBe('Asia/Shanghai')
    expect(toBindingDetail(wire)).toEqual(detail)
  })

  /** 验证可选分桶参数均未配置时不输出额外键。 */
  it('三项都没配时一个键都不写出去，别把缺席写成 null', () => {
    const wire = fromBindingDetail({
      nodeKey: 's1:t1',
      range: { lastWindow: '1h' },
    })

    expect(Object.keys(wire).sort()).toEqual(['node_key', 'range'])
  })

  /** 验证无法识别的聚合档位按未配置处理。 */
  it('认不出的聚合档按没配处理，不原样带进载荷', () => {
    expect(toBindingDetail({ node_key: 's1:t1', aggregate: 'avgg' })).toEqual({
      nodeKey: 's1:t1',
      range: {},
    })
  })

  /** 验证空字符串桶宽与时区按未配置处理。 */
  it('空串的桶宽与时区按没配处理', () => {
    expect(
      toBindingDetail({ node_key: 's1:t1', interval: '', timezone: '' }),
    ).toEqual({ nodeKey: 's1:t1', range: {} })
  })

  /** 验证台账忽略分桶参数并保留自然日时区配置。 */
  it('普通台账不带分桶参数，自然日台账的时区可完整往返', () => {
    const wire = fromBindingDetail({
      datasetKey: 'ds:energy_log:进水量',
      range: { lastWindow: '1h' },
    })

    expect(Object.keys(wire).sort()).toEqual(['dataset_key', 'range'])
    expect(toBindingDetail({ dataset_key: 'ds:a:b', interval: '15m' })).toEqual(
      { datasetKey: 'ds:a:b', range: {} },
    )
    const daily = {
      datasetKey: 'ds:a:b',
      range: { lastWindow: 'today' },
      timezone: 'Asia/Shanghai',
    }
    expect(toBindingDetail(fromBindingDetail(daily))).toEqual(daily)
  })

  /** 验证取数说明依据内部字段区分点位与台账分支。 */
  it('按自身形状判别是哪一支，不看 source_kind', () => {
    expect(toBindingDetail({ dataset_key: 'ds:a:b' })).toEqual({
      datasetKey: 'ds:a:b',
      range: {},
    })
    expect(toBindingDetail({ node_key: 's1:t1' })).toEqual({
      nodeKey: 's1:t1',
      range: {},
    })
    expect(toBindingDetail({ what: 1 })).toBeNull()
  })
})

/** 验证派生规格与定值变换写回线形格式的规则。 */
describe('派生规格与定值变换写回线形', () => {
  /** 验证包含非字符串输入的派生计算保留原规格且不产出值。 */
  it('旧计算绑定含非字符串输入时不出数，整树保存和导出保留原规格', () => {
    const computeJson = { op: 'sum', inputs: ['a', 17], precision: 2 }
    const wire = bindingWire({
      source_kind: 'computed',
      compute_json: computeJson,
    })
    const binding = toBinding(wire)
    expect(createBindingReader(() => undefined)(binding, { a: 37 })).toEqual({
      state: 'ok',
      value: null,
    })
    const node = toNode({ ...nodeWire(), bindings: [wire] })
    expect(toLayoutInput([node])[0]?.bindings[0]?.compute_json).toEqual(
      computeJson,
    )
    expect(fromComputeSpec(binding.computeJson)).toEqual(computeJson)
  })

  /** 验证派生规格序列化时按需包含小数位字段。 */
  it('派生规格带小数位时写出去，不带就不写这个键', () => {
    expect(fromComputeSpec({ op: 'avg', inputs: ['a'], precision: 2 })).toEqual(
      {
        op: 'avg',
        inputs: ['a'],
        precision: 2,
      },
    )
    expect(fromComputeSpec({ op: 'sum', inputs: ['a', 'b'] })).toEqual({
      op: 'sum',
      inputs: ['a', 'b'],
    })
  })

  /** 验证定值变换序列化时完整输出三个字段。 */
  it('定值变换的三项都写出去，缺席的写 null', () => {
    expect(fromTransform({ scale: 2 })).toEqual({
      scale: 2,
      offset: null,
      round: null,
    })
    expect(fromTransform({ offset: 1, round: 2 })).toEqual({
      scale: null,
      offset: 1,
      round: 2,
    })
  })

  /** 验证空的派生规格与变换输入映射为空值。 */
  it('没有规格 / 没有变换时给 null', () => {
    expect(fromComputeSpec(null)).toBeNull()
    expect(fromTransform(null)).toBeNull()
  })
})

/** 验证节点、大屏、摘要与项目实体的映射规则。 */
describe('节点与大屏', () => {
  /** 验证节点几何、配置与绑定完成映射。 */
  it('节点的几何与配置原样带过来，绑定跟着转', () => {
    expect(toNode(nodeWire())).toMatchObject({
      id: 'n1',
      dashboardId: 'db1',
      zIndex: 5,
      isVisible: true,
      configJson: { title: '标题' },
    })
    expect(toNode(nodeWire()).bindings[0]?.fieldKey).toBe('value')
  })

  /** 验证大屏详情映射包含主题、外观与节点树。 */
  it('大屏带上主题、外观与整棵节点树', () => {
    const payload = toDashboard(dashboardWire())

    expect(payload).toMatchObject({
      id: 'db1',
      rowVersion: 3,
      schemaVersion: 1,
      themeJson: { accent: '#101010' },
    })
    expect(payload.nodes).toHaveLength(1)
  })

  /** 验证大屏详情载荷不包含公开令牌字段。 */
  it('载荷里没有公开令牌——详情不带这一列，补一个恒 null 的会让调用方以为读得到', () => {
    expect('publicToken' in toDashboard(dashboardWire())).toBe(false)
  })

  /** 验证大屏列表摘要仅包含规模等概览字段。 */
  it('列表项只带规模，不带节点树', () => {
    expect(
      toDashboardSummary({ ...dashboardWire(), has_thumbnail: false }),
    ).toMatchObject({
      nodeCount: 1,
      designWidth: 1920,
    })
  })

  /** 验证列表摘要包含缩略图标记而详情不包含。 */
  it('列表项带上有没有缩略图，整张大屏不谈这一列', () => {
    const wire = { ...dashboardWire(), has_thumbnail: true }
    expect(toDashboardSummary(wire).hasThumbnail).toBe(true)
    expect('hasThumbnail' in toDashboard(dashboardWire())).toBe(false)
  })

  /** 验证项目映射包含关联大屏数量。 */
  it('项目带上它下面有几张大屏', () => {
    expect(
      toProject({
        id: 'p1',
        name: '园区',
        description: null,
        theme_json: {},
        brand_json: {},
        dashboard_count: 4,
        created_at: '',
        updated_at: '',
      }),
    ).toMatchObject({ id: 'p1', dashboardCount: 4 })
  })
})
