/**
 * @fileoverview 建表与改表表单的编码建议、字段校验、表单回填与载荷组装契约测试。
 */
import { describe, expect, it } from 'vitest'
import type { DatasetTableSummary } from '@dt/contracts'

import {
  CODE_MAX,
  emptyTableForm,
  formStateOf,
  suggestCode,
  toCreateInput,
  toPatchInput,
  validateTableForm,
  type TableFormState,
} from '@/pages/Dataset/Tables/scripts/tableForm'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造已填妥必填项的测试表单状态。
 * @param over 需要覆盖的表单字段
 */
function filled(over: Partial<TableFormState> = {}): TableFormState {
  return { ...emptyTableForm(), code: 'energy', name: '能耗台账', ...over }
}

/**
 * 构造测试用台账摘要对象。
 * @param over 需要覆盖的摘要字段
 */
function table(over: Partial<DatasetTableSummary> = {}): DatasetTableSummary {
  return {
    id: 't1',
    code: 'energy_log',
    name: '能耗台账',
    description: null,
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: 90,
    last_collected_ts: null,
    is_enabled: false,
    column_count: 3,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/** 验证由台账名称生成编码建议的规则。 */
describe('编码建议', () => {
  /** 验证名称中的 ASCII 片段被规范化为下划线分隔的小写编码。 */
  it('把名称里的 ASCII 片段拼成合法编码', () => {
    expect(suggestCode('Energy Log 2026')).toBe('energy_log_2026')
  })

  /** 验证生成编码时会移除首尾多余分隔符。 */
  it('⚠ 首尾的下划线要削掉：后端的 pattern 要求首字符是字母或数字', () => {
    expect(suggestCode('  一号机组 Energy  ')).toBe('energy')
  })

  /** 验证无法提取合法字符时返回空字符串。 */
  it('⚠ 全中文推不出编码时就交回空串，不许胡乱兜一个', () => {
    expect(suggestCode('一号机组能耗台账')).toBe('')
  })

  /** 验证生成编码长度不超过上限约束。 */
  it('不超过后端的长度上限', () => {
    expect(suggestCode('a'.repeat(200)).length).toBe(CODE_MAX)
  })
})

/** 验证新建与编辑模式下的表单字段校验规则。 */
describe('校验', () => {
  /** 验证有效表单状态通过校验且无错误文案。 */
  it('填齐了就放行', () => {
    expect(validateTableForm(filled(), false)).toEqual({ code: '', name: '' })
  })

  /** 验证仅包含空白字符的名称判定为校验失败。 */
  it('名称只有空格等于没填', () => {
    expect(validateTableForm(filled({ name: '   ' }), false).name).not.toBe('')
  })

  /** 验证非法格式编码返回校验错误。 */
  it.each([['_bad'], ['有中文'], ['a b'], ['']])('编码 %s 不合法', (code) => {
    expect(validateTableForm(filled({ code }), false).code).not.toBe('')
  })

  /** 验证包含点号的编码被校验规则拒绝。 */
  it('⚠ 编码不许带点号：跨表引用按第一个点号切，带点的表别的公式引用不到', () => {
    expect(
      validateTableForm(filled({ code: 'plant.energy' }), false).code,
    ).toBe('只能用字母、数字与 _ -，且以字母或数字开头')
  })

  /** 验证合法格式编码通过校验。 */
  it.each([['energy'], ['a-b_c-d'], ['9lives']])('编码 %s 合法', (code) => {
    expect(validateTableForm(filled({ code }), false).code).toBe('')
  })

  /** 验证编辑模式下跳过编码校验。 */
  it('⚠ 编辑态不校验编码：那一格是禁用的，校验它只会挡住一次正常保存', () => {
    expect(validateTableForm(filled({ code: '' }), true).code).toBe('')
  })
})

/** 验证新建与编辑请求载荷的组装规则。 */
describe('出参组装', () => {
  /** 验证采集周期从秒换算为毫秒。 */
  it('周期按秒填、按毫秒送', () => {
    const input = toCreateInput(filled({ intervalSeconds: 3600 }))
    expect(input.collect_interval_ms).toBe(3_600_000)
  })

  /** 验证空白描述转换为 null。 */
  it('说明留空送 null 而不是空串', () => {
    expect(toCreateInput(filled()).description).toBeNull()
  })

  /** 验证留空的保留期转换为 null。 */
  it('保留期留空送 null——0 天在后端是「立刻删光」，正好相反', () => {
    expect(toCreateInput(filled()).retention_days).toBeNull()
  })

  /** 验证名称与编码提交前去除首尾空白。 */
  it('名称与编码两头的空格都削掉', () => {
    const input = toCreateInput(filled({ name: ' 能耗 ', code: ' energy ' }))
    expect([input.name, input.code]).toEqual(['能耗', 'energy'])
  })

  /** 验证编辑补丁载荷不包含编码字段。 */
  it('⚠ 改表的补丁里没有 code：改一次等于让每一处大屏绑定悄悄失效', () => {
    expect(toPatchInput(filled())).not.toHaveProperty('code')
  })

  /** 验证采集周期未变更时编辑补丁省略周期字段。 */
  it('⚠ 周期没动过就不进补丁：1500ms 铺成 2 秒再写回会悄悄改掉采集节奏', () => {
    const original = table({ collect_interval_ms: 1500 })
    const state = { ...formStateOf(original), name: '改个名' }
    expect(toPatchInput(state, original)).not.toHaveProperty(
      'collect_interval_ms',
    )
  })

  /** 验证采集周期变更时按毫秒值写入编辑补丁。 */
  it('周期改过照常提交', () => {
    const original = table({ collect_interval_ms: 1500 })
    const state = { ...formStateOf(original), intervalSeconds: 5 }
    expect(toPatchInput(state, original).collect_interval_ms).toBe(5000)
  })
})

/** 验证将既有台账摘要映射为表单状态的规则。 */
describe('把已有台账铺进表单', () => {
  /** 验证传入空值时返回默认空表单状态。 */
  it('null 即新建：给的是缺省表单', () => {
    expect(formStateOf(null)).toEqual(emptyTableForm())
  })

  /** 验证回填时正确换算周期并保留已有字段取值。 */
  it('毫秒换回秒，缺省值不覆盖已有取值', () => {
    const state = formStateOf(table())
    expect(state.intervalSeconds).toBe(3600)
    expect(state.retentionDays).toBe(90)
    expect(state.isEnabled).toBe(false)
  })

  /** 验证描述为 null 时回填为空字符串。 */
  it('⚠ 描述是 null 时铺成空串：输入框拿到 null 会显示成字面的 "null"', () => {
    expect(formStateOf(table()).description).toBe('')
  })

  /** 验证永久保留期回填为未定义值。 */
  it('永久保留铺成「没填」，而不是某个具体天数', () => {
    expect(
      formStateOf(table({ retention_days: null })).retentionDays,
    ).toBeUndefined()
  })
})
