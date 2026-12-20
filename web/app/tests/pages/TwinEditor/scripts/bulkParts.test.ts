/**
 * @fileoverview 批量创建部件测试，验证已认领节点过滤、去重以及部件命名与节点关联行为。
 */
import { describe, expect, it } from 'vitest'
import { normalizeTwinConfig } from '@dt/twin-config'

import {
  addPartsFromNodes,
  bulkPartCandidates,
} from '@/pages/TwinEditor/scripts/bulkParts'

const EMPTY = normalizeTwinConfig({}) // 空孪生配置测试夹具

// 已认领节点的孪生配置测试夹具
const WITH_PART = normalizeTwinConfig({
  parts: [{ id: 'p1', name: '一号泵', nodes: ['Pump_01'] }],
})

/** 验证批量建部件候选清单的认领标记行为。 */
describe('候选清单', () => {
  /** 验证候选清单标注已被认领节点及对应部件名称。 */
  it('标出谁已被认领，并说明是被哪个部件占的', () => {
    const rows = bulkPartCandidates(WITH_PART, ['Pump_01', 'Pump_02'])

    expect(rows).toEqual([
      { name: 'Pump_01', takenBy: '一号泵' },
      { name: 'Pump_02', takenBy: null },
    ])
  })

  /** 验证无部件配置时全部候选节点均未被认领。 */
  it('没有部件时全都可选', () => {
    const rows = bulkPartCandidates(EMPTY, ['A', 'B'])

    expect(rows.every((row) => row.takenBy === null)).toBe(true)
  })
})

/** 验证批量新建部件的命名、去重与跳过规则。 */
describe('批量新建', () => {
  /** 验证每个节点创建一个同名并关联该节点的部件。 */
  it('一个节点一个部件，名字取节点名、节点自动关联上', () => {
    const { config, ids } = addPartsFromNodes(EMPTY, ['Tank_A', 'Tank_B'])

    expect(ids).toHaveLength(2)
    expect(config.parts.map((part) => part.name)).toEqual(['Tank_A', 'Tank_B'])
    expect(config.parts.map((part) => part.nodes)).toEqual([
      ['Tank_A'],
      ['Tank_B'],
    ])
  })

  /** 验证批量新建时跳过已被其他部件认领的节点。 */
  it('已被认领的节点跳过——同一个节点挂两个部件会让两条规则打架', () => {
    const { config, ids } = addPartsFromNodes(WITH_PART, ['Pump_01', 'Pump_02'])

    expect(ids).toHaveLength(1)
    expect(config.parts).toHaveLength(2)
    expect(config.parts[1]?.name).toBe('Pump_02')
  })

  /** 验证批量新建时过滤空白名称并对重复节点去重。 */
  it('重复项与空名字只算一次', () => {
    const { config } = addPartsFromNodes(EMPTY, ['A', 'A', '  ', 'B'])

    expect(config.parts.map((part) => part.name)).toEqual(['A', 'B'])
  })

  /** 验证未选择任何节点时不新增部件。 */
  it('一个都没选时原样返回', () => {
    const { config, ids } = addPartsFromNodes(EMPTY, [])

    expect(ids).toEqual([])
    expect(config.parts).toEqual([])
  })
})
