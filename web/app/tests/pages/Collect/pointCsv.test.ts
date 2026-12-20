/** @fileoverview 点位 CSV 的拆行、表头校验、逐行解析、重码检测、模板生成与导出往返契约测试。 */
import { describe, expect, it } from 'vitest'
import type { CollectPoint } from '@dt/contracts'

import {
  CSV_COLUMNS,
  duplicatedCodes,
  parsePointCsv,
  pointsToCsv,
  splitCsvLine,
  templateCsv,
} from '@/pages/Collect/scripts/pointCsv'

const BOM = '﻿' // UTF-8 字节序标记
const HEADER = '点位编码,名称,寻址串,数据类型,单位,采样周期(ms)' // 最小测试表头

/**
 * 拼接带默认表头的 CSV 文本。
 * @param rows 数据行文本列表
 */
function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n')
}

/** 单行字段拆分行为。 */
describe('拆行', () => {
  /** 验证按普通逗号切分字段。 */
  it('普通逗号切成几格', () => {
    expect(splitCsvLine('a,b,c')).toEqual(['a', 'b', 'c'])
  })

  /** 验证引号包裹的逗号不触发切分。 */
  it('引号里的逗号不切——寻址串里带逗号是常事', () => {
    expect(splitCsvLine('a,"ns=2;s=A,B",c')).toEqual(['a', 'ns=2;s=A,B', 'c'])
  })

  /** 验证引号内连续双引号还原为单个双引号。 */
  it('引号里的两个连引号还原成一个', () => {
    expect(splitCsvLine('"他说""好""",b')).toEqual(['他说"好"', 'b'])
  })

  /** 验证保留行尾空字段。 */
  it('结尾的空格子留着，不悄悄少一列', () => {
    expect(splitCsvLine('a,b,')).toEqual(['a', 'b', ''])
  })
})

/** 表头识别与空文件校验。 */
describe('表头', () => {
  /** 验证带 BOM 的表头可正常识别。 */
  it('带 BOM 的表头照样认得出——不剥它就整表判成缺列', () => {
    const result = parsePointCsv(
      `${BOM}${csv('t1,温度,ns=2;s=T1,float,℃,1000')}`,
    )
    expect(result.fatal).toBeNull()
    expect(result.rows[0]?.item?.code).toBe('t1')
  })

  /** 验证支持英文字段名作为表头。 */
  it('英文字段名当表头也认', () => {
    const result = parsePointCsv('code,name,address\nt1,温度,ns=2;s=T1')
    expect(result.fatal).toBeNull()
  })

  /** 验证缺少必填列时整表拒绝并指明缺失列名。 */
  it('缺必填列时整表拒绝，并说清缺哪几列', () => {
    const result = parsePointCsv('名称,单位\n温度,℃')
    expect(result.fatal).toContain('点位编码')
    expect(result.rows).toEqual([])
  })

  /** 验证仅有表头时返回无数据行提示。 */
  it('只有表头时说「没有数据行」，不当成成功导入 0 条', () => {
    expect(parsePointCsv(HEADER).fatal).toBe('文件仅包含表头，未找到数据行')
  })

  /** 验证空文件返回明确提示。 */
  it('空文件说空文件', () => {
    expect(parsePointCsv('').fatal).toBe('文件是空的')
  })
})

/** 逐行字段解析与校验行为。 */
describe('逐行解析', () => {
  /** 验证保留含现场符号的合法点位编码与寻址串。 */
  it.each([
    'RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ',
    'ns=2;s=RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ',
    '_Pump[1]/Pressure+Setpoint',
  ])('保留包含现场符号的点位编码 %s 与寻址串', (code) => {
    const address = 'ns=2;s=RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ'
    const row = parsePointCsv(csv(`${code},压力泵频率,${address}`)).rows[0]
    expect(row?.error).toBeNull()
    expect(row?.item).toMatchObject({ code, address, name: '压力泵频率' })
  })

  /** 验证含逗号与双引号的编码按转义规则原样解析。 */
  it('包含逗号和双引号的编码按 CSV 转义原样解析', () => {
    const row = parsePointCsv(
      csv('"Pump[1],""Pressure""",压力,ns=2;s=Pressure'),
    ).rows[0]
    expect(row?.item?.code).toBe('Pump[1],"Pressure"')
    expect(row?.error).toBeNull()
  })

  /** 验证拒绝不合规的点位编码。 */
  it.each(['pump:freq', 'pump freq', 'pump\u0000freq', 'a'.repeat(65)])(
    '在提交前拒绝不合规的点位编码 %s',
    (code) => {
      const row = parsePointCsv(csv(`${code},频率,ns=2;s=Freq`)).rows[0]
      expect(row?.item).toBeNull()
      expect(row?.error).toContain('点位编码')
    },
  )

  /** 验证缺省列不写入解析结果以避免覆盖旧配置。 */
  it('缺省列不提交，避免更新时用默认值覆盖旧配置', () => {
    const item = parsePointCsv('code,name,address\nt1,温度,ns=2;s=T1').rows[0]
      ?.item
    expect(item).toEqual({ code: 't1', name: '温度', address: 'ns=2;s=T1' })
  })

  /** 验证允许仅含编码与待更新列且保留零值与否值。 */
  it('允许只有编码与待更新列，并保留明确的 0 和否', () => {
    const result = parsePointCsv(
      '点位编码,死区,归档,单位,名称,寻址串\nt1,0,否,  , ,',
    )
    expect(result.fatal).toBeNull()
    expect(result.rows[0]?.item).toEqual({
      code: 't1',
      deadband: 0,
      archive_enabled: false,
    })
  })

  /** 验证可选列全空时仅输出点位编码。 */
  it('所有可选列留空时只提交编码', () => {
    const header = CSV_COLUMNS.map((column) => column.label).join(',')
    const result = parsePointCsv(`${header}\nt1,,,,,,,,,`)
    expect(result.rows[0]?.item).toEqual({ code: 't1' })
  })

  /** 验证报错行号从 1 开始且不含表头。 */
  it('行号从 1 起且不含表头——报错要指得回文件里那一行', () => {
    const result = parsePointCsv(csv('t1,温度,ns=2;s=T1', ',缺编码,ns=2;s=T2'))
    expect(result.rows[1]?.line).toBe(2)
  })

  /** 验证空白行被跳过且不计为错误。 */
  it('空行被跳过，不报成「这一行读不了」', () => {
    const result = parsePointCsv(csv('t1,温度,ns=2;s=T1', '', '  '))
    expect(result.rows).toHaveLength(1)
  })

  /** 验证非法编码错误消息包含原编码内容。 */
  it('非法编码指名道姓地拒绝', () => {
    const row = parsePointCsv(csv('温度点,温度,ns=2;s=T1')).rows[0]
    expect(row?.item).toBeNull()
    expect(row?.error).toContain('温度点')
  })

  /** 验证未识别数据类型直接报错。 */
  it('认不出的数据类型直接拒，不悄悄回落成 float', () => {
    const row = parsePointCsv(csv('t1,温度,ns=2;s=T1,双精度')).rows[0]
    expect(row?.error).toContain('双精度')
  })

  /** 验证中文布尔值「是/否」可正确解析。 */
  it('「是 / 否」认得出布尔', () => {
    const text =
      '点位编码,名称,寻址串,归档\nt1,温度,ns=2;s=T1,否\nt2,压力,ns=2;s=P1,是'
    const rows = parsePointCsv(text).rows
    expect(rows.map((row) => row.item?.archive_enabled)).toEqual([false, true])
  })

  /** 验证无法识别的布尔值触发错误。 */
  it('看不出真假的字眼报错，不当成 false', () => {
    const text = '点位编码,名称,寻址串,归档\nt1,温度,ns=2;s=T1,也许'
    expect(parsePointCsv(text).rows[0]?.error).toContain('也许')
  })

  /** 验证低于下限的采样周期直接拒绝。 */
  it('采样周期低于下限时拒绝，而不是静默抬到下限', () => {
    const row = parsePointCsv(csv('t1,温度,ns=2;s=T1,float,,10')).rows[0]
    expect(row?.error).toContain('采样周期')
  })

  /** 验证单行错误不影响其余行继续解析。 */
  it('一行读不了不影响其它行', () => {
    const result = parsePointCsv(csv(',缺编码,ns=2;s=T2', 't1,温度,ns=2;s=T1'))
    expect(result.rows.filter((row) => row.item !== null)).toHaveLength(1)
  })
})

/** 文件内重复编码检测。 */
describe('撞码', () => {
  /** 验证列出文件内重复出现的点位编码。 */
  it('文件内重复的编码被列出来', () => {
    const result = parsePointCsv(csv('t1,温度,ns=2;s=T1', 't1,温度2,ns=2;s=T2'))
    expect(duplicatedCodes(result.rows)).toEqual(['t1'])
  })

  /** 验证无重复编码时返回空列表。 */
  it('没重复时是空数组', () => {
    const result = parsePointCsv(csv('t1,温度,ns=2;s=T1', 't2,压力,ns=2;s=P1'))
    expect(duplicatedCodes(result.rows)).toEqual([])
  })
})

/** 导入模板生成与导出往返一致性。 */
describe('模板与导出', () => {
  /** 验证模板文件包含 BOM 前缀。 */
  it('模板带 BOM——没有它 Excel 打开就是乱码', () => {
    expect(templateCsv().startsWith(BOM)).toBe(true)
  })

  /** 验证模板表头覆盖全部定义列。 */
  it('模板的表头覆盖全部列', () => {
    const header = templateCsv().slice(BOM.length).split('\r\n')[0] ?? ''
    expect(splitCsvLine(header)).toEqual(CSV_COLUMNS.map((c) => c.label))
  })

  /** 验证模板包含样例数据行。 */
  it('模板里有样例行，用户才知道寻址串长什么样', () => {
    expect(templateCsv().split('\r\n').length).toBeGreaterThan(2)
  })

  /** 验证点位导出后再导入可还原原始字段与带逗号寻址串。 */
  it('导出再导入回来是同一批点位——导入导出闭环', () => {
    const points: CollectPoint[] = [
      {
        id: 'p1',
        source_id: 's1',
        node_key: 's1:t1',
        code: 't1',
        name: '出口温度',
        address: 'ns=2;s=A,B',
        data_type: 'float',
        unit: '℃',
        sampling_interval_ms: 500,
        deadband: 0.5,
        archive_enabled: false,
        archive_max_interval_ms: 30_000,
        archive_retention_days: 90,
        created_at: '2026-08-16T00:00:00.000Z',
        updated_at: '2026-08-16T00:00:00.000Z',
      },
    ]
    const parsed = parsePointCsv(pointsToCsv(points))
    expect(parsed.fatal).toBeNull()
    expect(parsed.rows[0]?.item).toEqual({
      code: 't1',
      name: '出口温度',
      address: 'ns=2;s=A,B',
      data_type: 'float',
      unit: '℃',
      sampling_interval_ms: 500,
      deadband: 0.5,
      archive_enabled: false,
      archive_max_interval_ms: 30_000,
      archive_retention_days: 90,
    })
  })

  /**
   * 构造用于导出测试的点位数据。
   * @param over 需要覆盖的点位字段
   */
  function exported(over: Partial<CollectPoint>): CollectPoint {
    return {
      id: 'p1',
      source_id: 's1',
      node_key: 's1:t1',
      code: 't1',
      name: '出口温度',
      address: 'ns=2;s=A',
      data_type: 'float',
      unit: null,
      sampling_interval_ms: 1000,
      deadband: 0,
      archive_enabled: true,
      archive_max_interval_ms: 60_000,
      archive_retention_days: null,
      created_at: '2026-08-16T00:00:00.000Z',
      updated_at: '2026-08-16T00:00:00.000Z',
      ...over,
    }
  }

  /** 验证公式前缀文本在导出时转义并在导回后还原。 */
  it('⚠ 公式开头的名称导出时垫一个单引号，Excel 打开不当公式执行；导回来原样', () => {
    const csv = pointsToCsv([
      exported({ name: '=HYPERLINK("http://x","click")', unit: '+1' }),
    ])
    const row = splitCsvLine(csv.split('\r\n')[1] ?? '')
    expect(row[1]?.startsWith("'=")).toBe(true)
    const item = parsePointCsv(csv).rows[0]?.item
    expect(item?.name).toBe('=HYPERLINK("http://x","click")')
    expect(item?.unit).toBe('+1')
  })

  /** 验证寻址串与编码不做公式转义。 */
  it('寻址串与编码不加单引号', () => {
    const csv = pointsToCsv([exported({ address: '-1' })])
    expect(splitCsvLine(csv.split('\r\n')[1] ?? '')[3]).toBe('-1')
  })

  /** 验证点位描述支持导出与导回往返。 */
  it('描述随导出导入一起往返，批量也能改描述', () => {
    const csv = pointsToCsv([exported({ description: '一号机送风温度' })])
    expect(parsePointCsv(csv).rows[0]?.item?.description).toBe('一号机送风温度')
  })

  /** 验证多行描述导出再导入后保持完整不拆行。 */
  it('多行描述经引号包裹导出后再导入保持完整不拆行', () => {
    const multiline = '第一行备注\n第二行备注\r\n第三行含"引号",逗号'
    const csv = pointsToCsv([exported({ description: multiline })])
    const parsed = parsePointCsv(csv)
    expect(parsed.fatal).toBeNull()
    expect(parsed.rows).toHaveLength(1)
    expect(parsed.rows[0]?.error).toBeNull()
    expect(parsed.rows[0]?.item?.description).toBe(multiline)
  })

  /** 验证旧表头「死区」兼容映射为归档死区字段。 */
  it('老模板的「死区」表头照样认成归档死区', () => {
    const parsed = parsePointCsv('点位编码,死区\r\nt1,0.5\r\n')
    expect(parsed.rows[0]?.item?.deadband).toBe(0.5)
  })
})

/** 验证兼容导入已有点位的 1 毫秒归档心跳。 */
it('兼容导入已有点位的 1 毫秒归档心跳', () => {
  const result = parsePointCsv('点位编码,归档心跳(ms)\nfixture,1')
  expect(result.rows[0]?.item).toEqual({
    code: 'fixture',
    archive_max_interval_ms: 1,
  })
})
