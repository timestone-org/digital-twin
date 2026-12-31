/**
 * @fileoverview 台账页助手交互面的测试套件，验证只读列查询、上下文快照截断、公式提议与未知工具拒绝行为。
 */
import { describe, expect, it } from 'vitest'
import type { AssistantToolCall, DatasetColumn } from '@dt/contracts'

import { createTableSurface } from '@/pages/Dataset/TableDetail/scripts/aiSurface'

/**
 * 构造台账列测试对象。
 * @param key 列标识
 * @param formula 公式表达式，为空时表示人工录入列
 */
function column(key: string, formula: string | null): DatasetColumn {
  return {
    id: `id-${key}`,
    table_id: 't1',
    key,
    name: key,
    unit: 'kWh',
    decimals: null,
    data_type: 'number',
    source: formula === null ? 'manual' : 'formula',
    agg: 'last',
    node_key: null,
    formula,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: '',
    updated_at: '',
  }
}

/**
 * 构造助手工具调用请求对象。
 * @param name 工具名称
 * @param args 工具调用参数
 */
function call(name: string, args: Record<string, unknown>): AssistantToolCall {
  return { call_id: 'c1', name, arguments: args }
}

/**
 * 初始化台账页助手交互面实例。
 * @param columns 初始列配置列表
 */
function setup(columns: DatasetColumn[] = [column('本期', null)]) {
  return createTableSurface({
    tableId: () => 't1',
    tableName: () => '光伏日报',
    columns: () => columns,
  })
}

/** 验证列读取工具与上下文快照生成规则。 */
describe('读列', () => {
  /** 验证返回台账标识及列数信息。 */
  it('给出台账身份与每一列的取值来源', async () => {
    const table = setup()
    const shot = (await table.surface.run(
      call('dataset.read_columns', {}),
    )) as Record<string, unknown>
    expect(shot).toMatchObject({ table_id: 't1', column_count: 1 })
  })

  /** 验证公式列返回当前公式表达式。 */
  it('公式列带着它现在的表达式', async () => {
    const table = setup([column('增量', '{本期} - PREV({本期}, 1)')])
    const shot = (await table.surface.run(
      call('dataset.read_columns', {}),
    )) as Record<string, unknown>
    const columns = shot.columns as Record<string, unknown>[]
    expect(columns[0]).toMatchObject({
      key: '增量',
      source: 'formula',
      formula: '{本期} - PREV({本期}, 1)',
    })
  })

  /** 验证快照对超长公式与大量列进行有界截断。 */
  it('snapshot 对大量超长公式列做有界截断，避免突破 40000 字符上下文上限', () => {
    const longFormula = `{a} + ${'1'.repeat(1800)}`
    const columns = Array.from({ length: 100 }, (_, idx) =>
      column(`col_${idx}`, longFormula),
    )
    const table = setup(columns)
    const snap = table.surface.snapshot()
    const serialized = JSON.stringify(snap)
    expect(serialized.length).toBeLessThan(40_000)
    expect(snap.column_count).toBe(100)
    expect(snap.columns_truncated).toBe(true)
    const listed = snap.columns as Record<string, unknown>[]
    expect(listed).toHaveLength(60)
    expect(listed[0]?.formula_truncated).toBe(true)
  })
})

/** 验证公式提议工具的状态写入与参数校验规则。 */
describe('提议公式', () => {
  /** 验证提议工具仅记录待确认提议内容。 */
  it('落进待确认的提议里，而不是写库', async () => {
    const table = setup()
    await table.surface.run(
      call('dataset.propose_formula', {
        column_key: '增量',
        formula: '{本期} - PREV({本期}, 1)',
        reading: '本期减去上一期',
      }),
    )
    expect(table.proposal.value).toMatchObject({
      columnKey: '增量',
      formula: '{本期} - PREV({本期}, 1)',
    })
  })

  /** 验证提议已存在列时返回已有列标记。 */
  it('如实告诉模型这一列是新建还是改现有', async () => {
    const table = setup([column('本期', null)])
    const got = (await table.surface.run(
      call('dataset.propose_formula', {
        column_key: '本期',
        formula: '1 + 1',
        reading: '随便',
      }),
    )) as Record<string, unknown>
    expect(got.is_existing_column).toBe(true)
    expect(table.proposal.value?.isExisting).toBe(true)
  })

  /** 验证提议未存在列时返回新建标记。 */
  it('新列的提议标成新建', async () => {
    const table = setup([column('本期', null)])
    const got = (await table.surface.run(
      call('dataset.propose_formula', {
        column_key: '还没有的列',
        formula: '1 + 1',
        reading: '随便',
      }),
    )) as Record<string, unknown>
    expect(got.is_existing_column).toBe(false)
  })

  /** 验证缺少必需参数时抛出错误且不保留不完整提议。 */
  it('少了参数就抛，不留下一条半截的提议', async () => {
    const table = setup()
    await expect(
      table.surface.run(call('dataset.propose_formula', { column_key: 'x' })),
    ).rejects.toThrow(/formula/)
    expect(table.proposal.value).toBeNull()
  })
})

/** 验证未注册工具调用的拒绝行为。 */
describe('这一页只有这两个工具', () => {
  /** 验证调用不支持的工具名时抛出异常。 */
  it('认不出的一律抛，不静默成功', async () => {
    const table = setup()
    await expect(
      table.surface.run(call('dashboard.write_binding', {})),
    ).rejects.toThrow(/dashboard\.write_binding/)
  })
})
