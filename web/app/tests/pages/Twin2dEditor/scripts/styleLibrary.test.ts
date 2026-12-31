/**
 * @fileoverview 验证样式库列表合并、来源操作权限推导与关键字过滤契约。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_EDGE_PRESETS,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  twin2dStyleLibFilter,
  twin2dStyleLibRows,
} from '@/pages/Twin2dEditor/scripts/styleLibrary'
import type { Twin2dStyleLibRow } from '@/pages/Twin2dEditor/scripts/styleLibrary'

/**
 * 读取列表首项 ID，列表为空时抛出错误。
 * @param list 含 ID 字段的列表
 * @param what 错误提示中的集合名称
 */
function firstId(list: readonly { id: string }[], what: string): string {
  const id = list[0]?.id
  if (id === undefined) throw new Error(`${what} 是空的`)
  return id
}

const BUILTIN_ID = firstId(TWIN_2D_BUILTIN_NODE_STYLES, '预置节点样式库') // 测试用预置节点样式 ID
const PRESET_EDGE_ID = firstId(TWIN_2D_EDGE_PRESETS, '预置连线样式库') // 测试用预置连线样式 ID

// 包含内置覆盖、自建样式与引用节点的测试配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  styles: [
    { id: BUILTIN_ID, name: '压着的' },
    { id: 'mine', name: '自建' },
  ],
  edgeStyles: [{ id: PRESET_EDGE_ID }, { id: 'own-wire', name: '自建线' }],
  nodes: [
    { id: 'n1', styleId: 'mine' },
    { id: 'n2', styleId: 'mine' },
  ],
})

/**
 * 按行键查找样式库列表项，缺失时抛出错误。
 * @param rows 样式库行列表
 * @param key 目标行键
 */
function rowOf(
  rows: readonly Twin2dStyleLibRow[],
  key: string,
): Twin2dStyleLibRow {
  const found = rows.find((row) => row.key === key)
  if (found === undefined) throw new Error(`库里没有 ${key}`)
  return found
}

const ROWS = twin2dStyleLibRows(CONFIG) // 测试配置推导出的样式库列表

/** 验证节点与连线样式合并为一列后的排序和文案。 */
describe('并成一列', () => {
  /** 验证节点样式排在连线样式之前。 */
  it('节点样式在前、连线样式在后', () => {
    const kinds = [...new Set(ROWS.map((row) => row.kind))]

    expect(kinds).toEqual(['styles', 'edgeStyles'])
  })

  /** 验证结果包含全部预置样式及文档自建样式。 */
  it('预置库整份都在，文档里自建的接在后面', () => {
    expect(ROWS.filter((row) => row.kind === 'styles')).toHaveLength(
      TWIN_2D_BUILTIN_NODE_STYLES.length + 1,
    )
    expect(ROWS.filter((row) => row.kind === 'edgeStyles')).toHaveLength(
      TWIN_2D_EDGE_PRESETS.length + 1,
    )
  })

  /** 验证未命名样式回退显示其 ID。 */
  it('没起名的那一份退到 id，不留一行空白', () => {
    expect(rowOf(ROWS, `edgeStyles:${PRESET_EDGE_ID}`).name).not.toBe('')
  })

  /** 验证副文案包含类别与样式 ID。 */
  it('副名写着类别与 id', () => {
    expect(rowOf(ROWS, 'styles:mine').note).toContain('mine')
    expect(rowOf(ROWS, 'styles:mine').note).toContain('节点样式')
  })
})

/** 验证样式来源决定可用操作与引用计数。 */
describe('来路决定给哪几枚键', () => {
  /** 验证覆盖内置样式允许恢复内置且不允许删除。 */
  it('压着覆盖的那一档给恢复内置，不给删除', () => {
    const row = rowOf(ROWS, `styles:${BUILTIN_ID}`)

    expect(row.origin).toBe('override')
    expect(row.originLabel).toBe('覆盖内置')
    expect(row.canRestore).toBe(true)
    expect(row.canRemove).toBe(false)
  })

  /** 验证自建样式允许删除且不允许恢复内置。 */
  it('自建的那一档给删除，不给恢复内置', () => {
    const row = rowOf(ROWS, 'styles:mine')

    expect(row.origin).toBe('custom')
    expect(row.canRestore).toBe(false)
    expect(row.canRemove).toBe(true)
  })

  /** 验证纯内置样式既不允许恢复也不允许删除。 */
  it('只在预置库里的那一档两枚都不给', () => {
    const clean = twin2dStyleLibRows(normalizeTwin2dConfig({}))
    const row = rowOf(clean, `styles:${BUILTIN_ID}`)

    expect(row.origin).toBe('builtin')
    expect(row.canRestore).toBe(false)
    expect(row.canRemove).toBe(false)
  })

  /** 验证准确统计引用该样式的实体数量。 */
  it('数得出还有几个实体在用', () => {
    expect(rowOf(ROWS, 'styles:mine').usedBy).toBe(2)
    expect(rowOf(ROWS, `styles:${BUILTIN_ID}`).usedBy).toBe(0)
  })
})

/** 验证样式库列表关键字过滤规则。 */
describe('关键字过滤', () => {
  /** 验证空白关键字返回原列表引用。 */
  it('空白串不过滤，交回原样那一列', () => {
    expect(twin2dStyleLibFilter(ROWS, '   ')).toBe(ROWS)
  })

  /** 验证可按样式名称匹配过滤。 */
  it('按名字找', () => {
    const hit = twin2dStyleLibFilter(ROWS, '自建')

    expect(hit.map((row) => row.id)).toEqual(['mine', 'own-wire'])
  })

  /** 验证可按样式 ID 匹配过滤。 */
  it('按 id 也找得到', () => {
    const hit = twin2dStyleLibFilter(ROWS, 'own-wire')

    expect(hit.map((row) => row.id)).toEqual(['own-wire'])
  })

  /** 验证关键字匹配忽略大小写。 */
  it('大小写不敏感', () => {
    const hit = twin2dStyleLibFilter(ROWS, 'OWN-WIRE')

    expect(hit).toHaveLength(1)
  })

  /** 验证无匹配项时返回空列表。 */
  it('一条都不匹配就交回空表', () => {
    expect(twin2dStyleLibFilter(ROWS, '不存在的东西')).toEqual([])
  })
})
