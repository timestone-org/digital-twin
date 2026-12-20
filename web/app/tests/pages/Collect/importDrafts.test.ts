/** @fileoverview 勾选浏览节点转为待建点位草稿、编码校验与提交体构造单元测试。 */
import { describe, expect, it } from 'vitest'
import type { CollectBrowseItem } from '@dt/contracts'

import { toNodes, variableIndex } from '@/pages/Collect/scripts/browseTree'
import {
  codeProblems,
  toDrafts,
  toPointItems,
} from '@/pages/Collect/scripts/importDrafts'
import type { ImportDraft } from '@/pages/Collect/scripts/importDrafts'

/**
 * 构造采集浏览节点夹具。
 * @param address 节点寻址串
 * @param overrides 需要覆盖的节点字段
 */
function browsed(
  address: string,
  overrides: Partial<CollectBrowseItem> = {},
): CollectBrowseItem {
  return {
    address,
    name: address,
    has_children: false,
    is_variable: true,
    data_type: null,
    ...overrides,
  }
}

// 测试用地址空间节点夹具
const NODES = toNodes([
  browsed('ns=2;s=A.Temp', { name: '温度', data_type: 'float' }),
  browsed('ns=2;s=B.Temp', { name: '温度二', data_type: 'float' }),
  browsed('ns=2;s=测试.出口温度', { name: '出口温度' }),
  browsed('ns=2;s=C.Note', { name: '备注', data_type: 'string' }),
])
const INDEX = variableIndex(NODES) // 测试节点变量索引

/**
 * 将示例中文名称转写为拼音编码。
 * @param text 待转写文本
 */
function romanize(text: string): string {
  return text === '出口温度' ? 'chu_kou_wen_du' : ''
}

/**
 * 构造导入草稿夹具。
 * @param code 点位编码
 * @param address 节点寻址串
 */
function draft(code: string, address = 'ns=2;s=A.Temp'): ImportDraft {
  return { address, name: '温度', code, fieldType: 'float' }
}

/** 节点转导入草稿测试。 */
describe('勾中的节点转成草稿', () => {
  /** 验证草稿保留节点名称、寻址串与数据类型。 */
  it('名字来自节点、寻址串原样带过去、类型来自现场', () => {
    expect(toDrafts(['ns=2;s=C.Note'], INDEX, new Set())).toEqual([
      {
        address: 'ns=2;s=C.Note',
        name: '备注',
        code: 'note',
        fieldType: 'string',
      },
    ])
  })

  /** 验证同批推荐编码冲突时自动追加序号。 */
  it('同批里撞码时挂序号，不让整批被 400 打回', () => {
    const drafts = toDrafts(
      ['ns=2;s=A.Temp', 'ns=2;s=B.Temp'],
      INDEX,
      new Set(),
    )
    expect(drafts.map((one) => one.code)).toEqual(['temp', 'temp_2'])
  })

  /** 验证与已有编码冲突时自动追加序号。 */
  it('与库里已有的编码撞了同样挂序号', () => {
    const drafts = toDrafts(
      ['ns=2;s=A.Temp'],
      INDEX,
      new Set(['temp', 'temp_2']),
    )
    expect(drafts[0]?.code).toBe('temp_3')
  })

  /** 验证中文名节点可按转写函数生成编码进入草稿。 */
  it('⚠ 中文名的节点照样进草稿，编码按转写推出来', () => {
    const drafts = toDrafts(
      ['ns=2;s=测试.出口温度'],
      INDEX,
      new Set(),
      romanize,
    )
    expect(drafts.map((one) => one.code)).toEqual(['chu_kou_wen_du'])
  })

  /** 验证无法转写时留空编码并保留草稿条目。 */
  it('⚠ 转写不出来时编码留空，但节点**不许**被丢掉', () => {
    const drafts = toDrafts(['ns=2;s=测试.出口温度'], INDEX, new Set())
    expect(drafts).toHaveLength(1)
    expect(drafts[0]?.code).toBe('')
  })

  /** 验证缺失数据类型时草稿保留空值等待兜底。 */
  it('现场没读到类型时留 null，由整批那一档兜', () => {
    const drafts = toDrafts(['ns=2;s=测试.出口温度'], INDEX, new Set())
    expect(drafts[0]?.fieldType).toBeNull()
  })

  /** 验证不在变量索引中的地址会被忽略。 */
  it('不在索引里的地址（比如对象节点）直接忽略', () => {
    expect(toDrafts(['ns=2;s=Nope'], INDEX, new Set())).toEqual([])
  })
})

/** 草稿编码合法性与冲突校验测试。 */
describe('编码逐条判合法', () => {
  /** 验证合法编码无校验错误。 */
  it('合法的编码没有毛病', () => {
    expect(codeProblems([draft('outlet_temp')], new Set()).size).toBe(0)
  })

  /** 验证空编码返回必填错误提示。 */
  it('空编码要人填，且说清是为什么', () => {
    const found = codeProblems([draft('')], new Set())
    expect(found.get('ns=2;s=A.Temp')).toContain('必填')
  })

  /** 验证中文与内部空白编码被拒绝。 */
  it('中文与内部空白不属于点位编码的可见 ASCII 范围', () => {
    expect(codeProblems([draft('出口温度')], new Set()).size).toBe(1)
    expect(codeProblems([draft('outlet temp')], new Set()).size).toBe(1)
  })

  /** 验证包含常见现场符号的合法编码通过校验。 */
  it.each(['_temp', '#Pump[1]', 'ns=2;s=RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ'])(
    '现场符号编码 %s 可用于浏览节点导入',
    (code) => {
      expect(codeProblems([draft(code)], new Set()).size).toBe(0)
    },
  )

  /** 验证包含冒号或控制字符的编码被拒绝。 */
  it.each(['pump:freq', 'pump\u0000freq', 'pump\u007ffreq'])(
    '冒号与控制字符编码 %s 必须拒绝',
    (code) => {
      expect(codeProblems([draft(code)], new Set()).size).toBe(1)
    },
  )

  /** 验证含井号编码仍参与批次内与已存编码去重校验。 */
  it('包含 # 的相同编码仍报告本批与已有点位的重复', () => {
    const code = 'Pump#1'
    expect(
      codeProblems([draft(code), draft(code, 'ns=2;s=B.Temp')], new Set()).get(
        'ns=2;s=B.Temp',
      ),
    ).toContain('第 1 行')
    expect(codeProblems([draft(code)], new Set([code])).size).toBe(1)
  })

  /** 验证超过长度上限的编码报错。 */
  it('超过 64 个字符要报出来，不然整批 422', () => {
    expect(codeProblems([draft('a'.repeat(65))], new Set()).size).toBe(1)
  })

  /** 验证批次内重复编码提示对应冲突行号。 */
  it('本批里撞码的那一行指到跟谁撞了', () => {
    const found = codeProblems(
      [draft('temp'), draft('temp', 'ns=2;s=B.Temp')],
      new Set(),
    )
    expect(found.get('ns=2;s=B.Temp')).toContain('第 1 行')
  })

  /** 验证与数据源已有点位重名时提示冲突错误。 */
  it('⚠ 与库里已有的撞码也要拦：后端一批原子，一条 409 是整批被拒', () => {
    const found = codeProblems([draft('temp')], new Set(['temp']))
    expect(found.get('ns=2;s=A.Temp')).toContain(
      '已被当前数据源中的其他点位使用',
    )
  })

  /** 验证校验前会忽略编码首尾空白。 */
  it('两头的空白不算数，按去空白后的编码判', () => {
    expect(codeProblems([draft('  temp  ')], new Set()).size).toBe(0)
  })
})

/** 导入草稿转换为提交载荷测试。 */
describe('草稿装成提交体', () => {
  const DEFAULTS = {
    fallbackType: 'int',
    samplingIntervalMs: 500,
    archiveEnabled: true,
    deadband: 0.5,
    retentionDays: 30,
  } as const

  /** 验证批量默认配置应用于草稿且去除编码首尾空白。 */
  it('整批的设置套到每一项上，编码去两头空白', () => {
    expect(toPointItems([draft('  temp ')], DEFAULTS)).toEqual([
      {
        code: 'temp',
        name: '温度',
        address: 'ns=2;s=A.Temp',
        data_type: 'float',
        sampling_interval_ms: 500,
        archive_enabled: true,
        deadband: 0.5,
        archive_retention_days: 30,
      },
    ])
  })

  /** 验证缺失类型时回退至默认数据类型。 */
  it('现场读到了类型就用现场的，兜底那一档只管没读到的', () => {
    const rows: ImportDraft[] = [
      { address: 'a', name: 'A', code: 'a', fieldType: 'string' },
      { address: 'b', name: 'B', code: 'b', fieldType: null },
    ]
    expect(toPointItems(rows, DEFAULTS).map((one) => one.data_type)).toEqual([
      'string',
      'int',
    ])
  })

  /** 验证关闭归档时死区归零且保留期置空。 */
  it('不记历史时死区归零、保留期落 null', () => {
    const items = toPointItems([draft('temp')], {
      ...DEFAULTS,
      archiveEnabled: false,
    })
    expect(items[0]?.deadband).toBe(0)
    expect(items[0]?.archive_retention_days).toBeNull()
  })

  /** 验证保留期为 0 时序列化为空值表示跟随全局策略。 */
  it('保留期 0 是「跟随全局策略」，落成 null 而不是 0', () => {
    const items = toPointItems([draft('temp')], {
      ...DEFAULTS,
      retentionDays: 0,
    })
    expect(items[0]?.archive_retention_days).toBeNull()
  })
})
