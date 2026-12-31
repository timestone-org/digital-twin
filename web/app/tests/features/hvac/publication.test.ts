/** @fileoverview 模型发布点位过滤、草稿换算、绑定完整性与心跳判定的单元测试。 */
import { describe, expect, it } from 'vitest'
import type { AcModelPublication, OpcuaNode } from '@dt/contracts'

import {
  PUBLISH_STALE_TICKS,
  PUBLISH_TICK_SECONDS,
  boundCount,
  draftOf,
  durationOptions,
  emptyDraft,
  heartbeatAgeSeconds,
  isDraftDirty,
  isDraftFullyBound,
  isHeartbeatStale,
  orphanedBindings,
  recommendationOptions,
  toPublicationInput,
} from '@/features/hvac/publication'

const INSTANCE = 'inst-1' // 测试用 OPC UA 实例标识
const KEYS = ['K11', 'K11+K12'] // 测试用服务组合键列表
const NOW = Date.parse('2026-08-15T10:00:00.000Z') // 测试基准时间戳

/**
 * 构造测试用 OPC UA 节点。
 * @param over 需要覆盖的节点字段
 */
function node(over: Partial<OpcuaNode> = {}): OpcuaNode {
  return {
    id: 'node-1',
    instance_id: INSTANCE,
    parent_id: null,
    node_class: 'variable',
    identifier: 'Temp',
    identifier_kind: 'string',
    node_id: 'ns=2;s=Temp',
    browse_name: 'Temp',
    data_type: 'double',
    value_rank: -1,
    array_dimensions: null,
    access_level: 3,
    initial_value: null,
    description: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over,
  }
}

/**
 * 构造测试用模型发布配置。
 * @param over 需要覆盖的发布配置字段
 */
function publication(over: Partial<AcModelPublication> = {}) {
  return {
    model_id: 'model-1',
    opcua_instance_id: INSTANCE,
    recommendation_node_id: 'region',
    recommendation_identifier: 'Recommend',
    shutdown_loss_node_id: null,
    shutdown_loss_identifier: null,
    is_enabled: true,
    is_fully_bound: true,
    unbound_set_keys: [],
    set_bindings: [
      { set_key: 'K11', node_id: 'a', identifier: 'A', is_serving: true },
      { set_key: 'K11+K12', node_id: 'b', identifier: 'B', is_serving: true },
    ],
    last_published_at: '2026-08-15T09:59:30.000Z',
    last_status: 'ok' as const,
    last_error: null,
    ...over,
  } satisfies AcModelPublication
}

/** 验证可选发布点位的类型与可写性过滤规则。 */
describe('可选点位的过滤', () => {
  /** 验证区域推荐点位仅保留字符串类型节点。 */
  it('区域推荐点位只列字符串型——分钟数塞不进它以外的任何类型', () => {
    const options = recommendationOptions([
      node({ id: 'text', data_type: 'string' }),
      node({ id: 'number', data_type: 'double' }),
      node({ id: 'flag', data_type: 'boolean' }),
    ])
    expect(options.map((item) => item.value)).toEqual(['text'])
  })

  /** 验证组合时长点位仅保留浮点类型节点。 */
  it('组合时间点位只列 float/double——整数型放不下 12.4', () => {
    const options = durationOptions([
      node({ id: 'f', data_type: 'float' }),
      node({ id: 'd', data_type: 'double' }),
      node({ id: 'i', data_type: 'int32' }),
      node({ id: 's', data_type: 'string' }),
    ])
    expect(options.map((item) => item.value)).toEqual(['f', 'd'])
  })

  /** 验证只读节点从所有发布选项中被排除。 */
  it('不可写的点位一个都不列——绑上去就是每分钟失败一次', () => {
    const readOnly = node({ id: 'ro', data_type: 'double', access_level: 1 })
    expect(durationOptions([readOnly])).toEqual([])
    expect(
      recommendationOptions([
        node({ id: 'ro2', data_type: 'string', access_level: 1 }),
      ]),
    ).toEqual([])
  })

  /** 验证点位选项标签包含完整 NodeId。 */
  it('选项上带出完整 NodeId——现场认的是它，不是 browse name', () => {
    const options = durationOptions([
      node({ id: 'x', browse_name: 'SetA', node_id: 'ns=2;s=SetA' }),
    ])
    expect(options[0]?.label).toContain('ns=2;s=SetA')
  })
})

/** 验证发布配置草稿还原与请求入参转换。 */
describe('草稿与入参', () => {
  /** 验证已保存发布配置可完整还原为草稿。 */
  it('已保存的配置能还原成草稿', () => {
    const draft = draftOf(publication(), KEYS)
    expect(draft.instanceId).toBe(INSTANCE)
    expect(draft.recommendationNodeId).toBe('region')
    expect(draft.setNodes).toEqual({ K11: 'a', 'K11+K12': 'b' })
  })

  /** 验证不在当前服务组合内的历史绑定不会进入草稿。 */
  it('落空的绑定不进草稿——那个键已经不在服务组合里，送回去会被拒', () => {
    const found = publication({
      set_bindings: [
        { set_key: 'K11', node_id: 'a', identifier: 'A', is_serving: true },
        { set_key: 'K99', node_id: 'z', identifier: 'Z', is_serving: false },
      ],
    })
    expect(Object.keys(draftOf(found, KEYS).setNodes)).toEqual(['K11'])
  })

  /** 验证未选择点位的组合不会出现在提交入参中。 */
  it('没选点位的组合整条不进入参——空 node_id 会被当成一个不存在的节点', () => {
    const draft = { ...emptyDraft(), instanceId: INSTANCE }
    draft.setNodes = { K11: 'a', 'K11+K12': '' }
    const input = toPublicationInput(draft, KEYS)
    expect(input.set_bindings).toEqual([{ set_key: 'K11', node_id: 'a' }])
  })

  /** 验证未绑定区域点位时提交 null 而非空字符串。 */
  it('没绑区域点位时送 null 而不是空串', () => {
    const input = toPublicationInput(
      { ...emptyDraft(), instanceId: INSTANCE },
      KEYS,
    )
    expect(input.recommendation_node_id).toBeNull()
    expect(input).not.toHaveProperty('shutdown_loss_node_id')
  })
})

/** 验证发布绑定的完整性判定规则。 */
describe('绑齐没有', () => {
  /** 验证仅配置关机失标点位可发布且部分开机绑定仍需补齐。 */
  it('可以仅发布关机失标时长，添加部分开机绑定后须补齐开机点位', () => {
    const draft = {
      ...emptyDraft(),
      instanceId: INSTANCE,
      shutdownLossNodeId: 'loss',
    }
    expect(isDraftFullyBound(draft, KEYS)).toBe(true)
    expect(isDraftFullyBound({ ...draft, setNodes: { K11: 'a' } }, KEYS)).toBe(
      false,
    )
    expect(toPublicationInput(draft, KEYS).shutdown_loss_node_id).toBe('loss')
  })
  /** 验证清除已保存的失标点位会标脏并显式提交 null。 */
  it('清除已保存的失标点位会标记更改并显式提交空值', () => {
    const found = publication({ shutdown_loss_node_id: 'loss' })
    const draft = draftOf(found, KEYS)
    expect(draft.shutdownLossNodeId).toBe('loss')
    draft.shutdownLossNodeId = ''
    expect(isDraftDirty(draft, found, KEYS)).toBe(true)
    expect(
      toPublicationInput(draft, KEYS, found).shutdown_loss_node_id,
    ).toBeNull()
  })
  /** 验证实例、区域点位与全部服务组合均绑定时判定为完整。 */
  it('实例 + 区域点位 + 每个组合都绑上才算绑齐', () => {
    const draft = draftOf(publication(), KEYS)
    expect(isDraftFullyBound(draft, KEYS)).toBe(true)
    expect(boundCount(draft, KEYS)).toBe(2)
  })

  /** 验证缺少任一服务组合点位时判定为未绑齐。 */
  it('差一个组合就不算——而「没绑齐不会发」要在页面上说出来', () => {
    const draft = draftOf(publication(), KEYS)
    draft.setNodes = { K11: 'a' }
    expect(isDraftFullyBound(draft, KEYS)).toBe(false)
    expect(boundCount(draft, KEYS)).toBe(1)
  })

  /** 验证无服务组合的模型判定为未绑齐。 */
  it('没有服务组合的模型不算绑齐——它没有可下发的数', () => {
    const draft = draftOf(publication(), [])
    expect(isDraftFullyBound(draft, [])).toBe(false)
  })

  /** 验证缺少区域推荐点位时判定为未绑齐。 */
  it('区域点位空着，组合全绑上也不算绑齐', () => {
    const draft = draftOf(publication({ recommendation_node_id: null }), KEYS)
    expect(isDraftFullyBound(draft, KEYS)).toBe(false)
  })
})

/** 验证发布草稿脏状态检测规则。 */
describe('脏没脏', () => {
  /** 验证未修改的还原草稿不判定为脏。 */
  it('原样还原的草稿不脏，保存按钮该是灰的', () => {
    const found = publication()
    expect(isDraftDirty(draftOf(found, KEYS), found, KEYS)).toBe(false)
  })

  /** 验证切换启用开关会判定为脏。 */
  it('改开关算脏', () => {
    const found = publication()
    const draft = { ...draftOf(found, KEYS), isEnabled: false }
    expect(isDraftDirty(draft, found, KEYS)).toBe(true)
  })

  /** 验证修改任一服务组合绑定点位会判定为脏。 */
  it('改任一组合的点位算脏', () => {
    const found = publication()
    const draft = draftOf(found, KEYS)
    draft.setNodes = { ...draft.setNodes, K11: 'other' }
    expect(isDraftDirty(draft, found, KEYS)).toBe(true)
  })

  /** 验证尚未配置时仅在选定实例后判定为脏。 */
  it('还没配过时，选了实例才算脏', () => {
    expect(isDraftDirty(emptyDraft(), null, KEYS)).toBe(false)
    expect(
      isDraftDirty({ ...emptyDraft(), instanceId: INSTANCE }, null, KEYS),
    ).toBe(true)
  })
})

/** 验证发布心跳年龄计算与陈旧判定规则。 */
describe('心跳', () => {
  /** 验证最近完成发布的心跳不判定为陈旧。 */
  it('刚发过就不算陈旧', () => {
    expect(isHeartbeatStale(publication(), NOW)).toBe(false)
  })

  /** 验证超过允许节拍未发布的心跳判定为陈旧。 */
  it('超过三拍没动就标红——那说明这条循环停了', () => {
    const stale = new Date(
      NOW - (PUBLISH_STALE_TICKS * PUBLISH_TICK_SECONDS + 10) * 1000,
    ).toISOString()
    expect(
      isHeartbeatStale(publication({ last_published_at: stale }), NOW),
    ).toBe(true)
  })

  /** 验证已启用且绑齐但从未发布的心跳判定为陈旧。 */
  it('已启用且绑齐却一次都没发过，同样是陈旧', () => {
    expect(
      isHeartbeatStale(publication({ last_published_at: null }), NOW),
    ).toBe(true)
  })

  /** 验证未启用的发布配置不判定心跳陈旧。 */
  it('没启用就不判——没启用本来就不该有心跳，标红只会教人无视这个颜色', () => {
    const off = publication({ is_enabled: false, last_published_at: null })
    expect(isHeartbeatStale(off, NOW)).toBe(false)
  })

  /** 验证未绑齐的发布配置不判定心跳陈旧。 */
  it('没绑齐也不判——它本来就没在发', () => {
    const partial = publication({
      is_fully_bound: false,
      last_published_at: null,
    })
    expect(isHeartbeatStale(partial, NOW)).toBe(false)
  })

  /** 验证从未发布时的心跳年龄返回 null。 */
  it('从来没发过的年龄是 null，不是 0', () => {
    expect(heartbeatAgeSeconds(null, NOW)).toBeNull()
  })
})

/** 验证已失效历史绑定的筛选规则。 */
describe('落空的绑定', () => {
  /** 验证筛出不再属于当前服务组合的绑定记录。 */
  it('挑出 set_key 已不在服务组合里的那些——留着不删，但要标出来', () => {
    const found = publication({
      set_bindings: [
        { set_key: 'K11', node_id: 'a', identifier: 'A', is_serving: true },
        { set_key: 'K99', node_id: 'z', identifier: 'Z', is_serving: false },
      ],
    })
    expect(orphanedBindings(found).map((item) => item.set_key)).toEqual(['K99'])
  })

  /** 验证尚未配置发布时返回空列表。 */
  it('还没配过时是空表，不是崩', () => {
    expect(orphanedBindings(null)).toEqual([])
  })
})
