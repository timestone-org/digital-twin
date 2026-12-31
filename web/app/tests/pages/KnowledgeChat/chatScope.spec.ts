/**
 * @fileoverview 知识库对话检索范围的标签展示、标识转换与切换逻辑测试。
 */
import { describe, expect, it } from 'vitest'
import type { KnowledgeChatScopeBase } from '@dt/contracts'

import type { KnowledgeBase } from '@/api/knowledge'
import {
  idsOf,
  scopeLabel,
  scopeOfIds,
  toggled,
} from '@/pages/KnowledgeChat/scripts/chatScope'

/**
 * 构造示例知识库对象。
 * @param id 知识库标识
 * @param name 知识库名称
 */
function baseOf(id: string, name: string): KnowledgeBase {
  return {
    id,
    name,
    description: '',
    strategy: 'hybrid',
    embeddingModel: null,
    dimensions: null,
    documentCount: 0,
    createdAt: '',
  }
}

/**
 * 按名称列表构造检索范围项。
 * @param names 知识库名称列表
 */
function scopeOf(...names: string[]): KnowledgeChatScopeBase[] {
  return names.map((name, index) => ({
    base_id: `b${index + 1}`,
    name,
    is_missing: false,
  }))
}

const BASES = [baseOf('b1', '手册库'), baseOf('b2', '规程库')] // 示例知识库列表

/** 检索范围标签展示相关测试。 */
describe('范围怎么显示', () => {
  /** 验证不限范围时返回全部知识库文案。 */
  it('不限库时写「全部知识库」', () => {
    expect(scopeLabel(null)).toBe('全部知识库')
  })

  /** 验证仅选一个知识库时显示其名称。 */
  it('只选了一个就写那个库的名字', () => {
    expect(scopeLabel(scopeOf('手册库'))).toBe('手册库')
  })

  /** 验证选择多个知识库时显示数量。 */
  it('选了几个就写个数', () => {
    expect(scopeLabel(scopeOf('手册库', '规程库'))).toBe('2 个知识库')
  })

  /** 验证仅剩已删除知识库时仍展示明确数量提示。 */
  it('只剩一个已删的库时也说得出，不显示空白', () => {
    const gone = [{ base_id: 'b9', name: '', is_missing: true }]

    expect(scopeLabel(gone)).toBe('1 个已删的库')
  })
})

/** 范围对象与标识列表转换相关测试。 */
describe('范围与 id 互摊', () => {
  /** 验证不限范围与 null 之间双向转换保持一致。 */
  it('不限库摊成 null，不是空表', () => {
    expect(idsOf(null)).toBeNull()
    expect(scopeOfIds(null, BASES)).toBeNull()
  })

  /** 验证按知识库标识补全名称信息。 */
  it('按 id 补出库名', () => {
    expect(scopeOfIds(['b2'], BASES)).toEqual([
      { base_id: 'b2', name: '规程库', is_missing: false },
    ])
  })

  /** 验证未知标识保留记录并标记为已不存在。 */
  it('清单里没有的照样留一条并标成已不存在', () => {
    expect(scopeOfIds(['b9'], BASES)).toEqual([
      { base_id: 'b9', name: '', is_missing: true },
    ])
  })
})

/** 单个知识库勾选切换相关测试。 */
describe('勾一个库', () => {
  /** 验证不限范围时取消勾选某库会返回其余库标识。 */
  it('不限库时点一个 = 从「全都算」里去掉它', () => {
    expect(toggled(null, 'b1', BASES)).toEqual(['b2'])
  })

  /** 验证勾选未选中的知识库会将其加入范围列表。 */
  it('没勾过的勾上', () => {
    expect(toggled(scopeOf('手册库'), 'b2', BASES)).toEqual(['b1', 'b2'])
  })

  /** 验证取消最后一个已选知识库时保留该项而不回退为全部。 */
  it('⚠ 取消最后一个勾不变成「全部」：那正是他刚排除掉的那些库', () => {
    expect(toggled(scopeOf('手册库'), 'b1', BASES)).toEqual(['b1'])
  })

  /** 验证知识库总数达 22 个时从全部范围收窄会直接选中目标库以遵守 20 库上限。 */
  it('存在 22 个知识库时从全部收窄直接选中当前库而不超过 20 个上限', () => {
    const bases22 = Array.from({ length: 22 }, (_, index) =>
      baseOf(`b${index}`, `库${index}`),
    )

    expect(toggled(null, 'b0', bases22)).toEqual(['b0'])
  })

  /** 验证知识库总数为 21 个边界值时从全部反选仍返回其余 20 个库。 */
  it('存在 21 个知识库时从全部反选仍保留其余 20 个库', () => {
    const bases21 = Array.from({ length: 21 }, (_, index) =>
      baseOf(`b${index}`, `库${index}`),
    )

    const next = toggled(null, 'b0', bases21)
    expect(next).toHaveLength(20)
    expect(next[0]).toBe('b1')
    expect(next.at(-1)).toBe('b20')
  })

  /** 验证已选中 20 个知识库时再追加新库会保持原有 20 项不变。 */
  it('已选满 20 个知识库时不再追加第 21 个库', () => {
    const bases22 = Array.from({ length: 22 }, (_, index) =>
      baseOf(`b${index}`, `库${index}`),
    )
    const scope20: KnowledgeChatScopeBase[] = Array.from(
      { length: 20 },
      (_, index) => ({
        base_id: `b${index}`,
        name: `库${index}`,
        is_missing: false,
      }),
    )

    const next = toggled(scope20, 'b20', bases22)
    expect(next).toHaveLength(20)
    expect(next).not.toContain('b20')
  })
})
