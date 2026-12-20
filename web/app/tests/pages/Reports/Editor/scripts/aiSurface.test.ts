/** @fileoverview 报告模板助手只改草稿，并复用真实校验、试算入口。 */
import { describe, expect, it, vi } from 'vitest'
import type {
  AssistantToolCall,
  ReportBody,
  ReportDocument,
  ReportPreview,
  ReportSchemas,
} from '@dt/contracts'

import {
  createReportSurface,
  REPORT_TOOLS,
} from '@/pages/Reports/Editor/scripts/aiSurface'

/** 报告模板助手测试夹具接口。 */
interface Harness {
  surface: ReturnType<typeof createReportSurface>
  draft: () => ReportBody
  inserted: ReportDocument[]
  validate: ReturnType<typeof vi.fn>
  preview: ReturnType<typeof vi.fn>
  shown: ReportPreview[]
}

const previewResult: ReportPreview = {
  is_valid: true,
  metrics: [],
  nodes: {},
  period: '2026-08',
  timezone: 'Asia/Shanghai',
  warnings: [],
}

/**
 * 构造测试用工具调用对象。
 * @param name 工具名称。
 * @param arguments_ 工具参数对象。
 */
function tool(
  name: string,
  arguments_: Record<string, unknown> = {},
): AssistantToolCall {
  return { call_id: `call-${name}`, name, arguments: arguments_ }
}

/**
 * 创建报告模板助手测试夹具。
 * @param canEdit 是否允许修改草稿。
 */
function harness(canEdit = true): Harness {
  let draft: ReportBody = {
    name: '能源月报',
    granularity: 'month',
    metrics: [],
    page_json: { orientation: 'portrait' },
    doc_json: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          content: [{ type: 'text', text: '运行摘要' }],
        },
      ],
    },
  }
  const inserted: ReportDocument[] = []
  const validation: ReportSchemas['ValidationOut'] = {
    is_valid: true,
    issues: [],
  }
  const validate = vi.fn().mockResolvedValue(validation)
  const preview = vi.fn().mockResolvedValue(previewResult)
  const shown: ReportPreview[] = []
  const surface = createReportSurface({
    templateId: () => 'report-1',
    draft: () => draft,
    setDraft: (value) => {
      draft = value
    },
    canEdit: () => canEdit,
    insert: (node) => inserted.push(node),
    validate,
    preview,
    showPreview: (value) => shown.push(value),
  })
  return { surface, draft: () => draft, inserted, validate, preview, shown }
}

/** 验证报告模板 AI 工作面的读写、校验、试算与权限行为。 */
describe('报告模板 AI 工作面', () => {
  /** 验证长正文支持续读并在核对原文后替换已有段落。 */
  it('报告长正文可以续读，并用原文核对后修改已有段落', async () => {
    const got = harness()
    const text = '甲'.repeat(300) + '最后的条件'
    got.draft().doc_json = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text }] },
        { type: 'paragraph', content: [{ type: 'text', text: '保留段落' }] },
      ],
    }
    expect(
      await got.surface.run(
        tool('report.read_content', { path: '0', offset: 300 }),
      ),
    ).toMatchObject({ text: '最后的条件', has_more: false })
    await got.surface.run(
      tool('report.replace_text', {
        path: '0',
        expected_text: text,
        text: '改进后的段落',
      }),
    )
    expect(got.draft().doc_json).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '改进后的段落' }],
        },
        { type: 'paragraph', content: [{ type: 'text', text: '保留段落' }] },
      ],
    })
    await expect(
      got.surface.run(
        tool('report.replace_text', {
          path: '0',
          expected_text: text,
          text: '重复写入',
        }),
      ),
    ).rejects.toThrow(/变化/)
  })

  /** 验证续读按完整字符计数且不会在窗口边界拆分多字节字符。 */
  it('续读按字符计数，窗口边界不会把单个字符拆开', async () => {
    const got = harness()
    got.draft().doc_json = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: '甲🌡乙' }] },
      ],
    }
    expect(
      await got.surface.run(
        tool('report.read_content', { path: '0', offset: 1, limit: 1 }),
      ),
    ).toMatchObject({
      text: '🌡',
      total_chars: 3,
      next_offset: 2,
    })
    expect(
      await got.surface.run(
        tool('report.read_content', { path: '0', offset: 2, limit: 1 }),
      ),
    ).toMatchObject({
      text: '乙',
      has_more: false,
      next_offset: null,
    })
  })

  /** 验证包含混合文字格式的段落支持读取并拒绝覆盖原草稿。 */
  it('混合文字格式允许读取但保留原草稿', async () => {
    const got = harness()
    const document = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '甲', marks: [{ type: 'bold' }] },
            { type: 'text', text: '乙' },
          ],
        },
      ],
    }
    got.draft().doc_json = document
    expect(
      await got.surface.run(tool('report.read_content', { path: '0' })),
    ).toMatchObject({
      text: '甲乙',
      can_replace_text: false,
    })
    await expect(
      got.surface.run(
        tool('report.replace_text', {
          path: '0',
          expected_text: '甲乙',
          text: '新值',
        }),
      ),
    ).rejects.toThrow(/复杂内容|文本格式/)
    expect(got.draft().doc_json).toEqual(document)
  })

  /** 验证报告结构分页读取能够访问第 120 项之后的节点。 */
  it('报告结构可以读取第120项以后的内容', async () => {
    const got = harness()
    got.draft().doc_json = {
      type: 'doc',
      content: Array.from({ length: 121 }, (_, index) => ({
        type: 'paragraph',
        content: [{ type: 'text', text: `段落${String(index)}` }],
      })),
    }
    const legacy = await got.surface.run(tool('report.read_draft'))
    expect(legacy).toMatchObject({ document: { is_truncated: true } })
    if (
      typeof legacy !== 'object' ||
      legacy === null ||
      !('document' in legacy)
    )
      throw new Error('缺少报告提纲')
    expect(legacy.document).toHaveProperty('items.length', 120)
    expect(legacy.document).not.toHaveProperty('next_offset')
    const current = await got.surface.run(
      tool('report.read_draft', { offset: 0 }),
    )
    expect(current).toMatchObject({
      document: { returned: 20, next_offset: 20 },
    })
    expect(
      await got.surface.run(tool('report.read_draft', { offset: 120 })),
    ).toMatchObject({
      document: { has_more: false, items: [{ path: '119' }, { path: '120' }] },
    })
  })
  /** 验证快照返回指标、页面设置与有界正文提纲。 */
  it('快照提供指标、页面设置和有界正文提纲', () => {
    const got = harness().surface.snapshot()
    expect(got['template_id']).toBe('report-1')
    expect(got['document']).toEqual({
      items: [
        { path: '', type: 'doc', text: '运行摘要' },
        { path: '0', type: 'heading', text: '运行摘要' },
      ],
      is_truncated: false,
    })
    expect(REPORT_TOOLS).toContain('report.preview_draft')
  })

  /** 验证正文提纲截断超限条数并仅保留紧凑的节点属性。 */
  it('正文提纲限制条数并只保留报告节点的紧凑属性', () => {
    const got = harness()
    const children: ReportDocument[] = Array.from(
      { length: 121 },
      (_, index) => ({
        type: 'dsChart',
        attrs: {
          title: `图表${index}`,
          limit: 100,
          keys: Array.from({ length: 12 }, (__, keyIndex) => `k${keyIndex}`),
          ignored: '不应进入提示词',
        },
      }),
    )
    got.draft().doc_json = { type: 'doc', content: children }
    const document = got.surface.snapshot()['document']
    expect(document).toEqual(expect.objectContaining({ is_truncated: true }))
    expect(JSON.stringify(document)).not.toContain('不应进入提示词')
    expect(JSON.stringify(document)).not.toContain('k11')
  })

  /** 验证可局部更新模板信息并按名称新增或覆盖指标。 */
  it('局部修改模板信息并按名称增改指标', async () => {
    const got = harness()
    await got.surface.run(
      tool('report.set_template', {
        name: '综合能源月报',
        description: '管理层摘要',
        granularity: 'month',
      }),
    )
    await got.surface.run(
      tool('report.upsert_metric', {
        name: '本期用电',
        mode: 'window_agg',
        table: 'energy_monthly',
        key: 'electricity',
        agg: 'sum',
        unit: 'kWh',
      }),
    )
    await got.surface.run(
      tool('report.upsert_metric', {
        name: '本期用电',
        mode: 'latest',
        table: 'energy_monthly',
        key: 'electricity',
      }),
    )
    expect(got.draft().name).toBe('综合能源月报')
    expect(got.draft().metrics).toEqual([
      {
        name: '本期用电',
        mode: 'latest',
        offset: 0,
        anchor: 'period',
        table: 'energy_monthly',
        key: 'electricity',
      },
    ])
  })

  /** 验证缺少必要来源、表达式或聚合方式时拒绝写入指标。 */
  it('拒绝缺少真实来源或表达式的指标', async () => {
    const got = harness()
    await expect(
      got.surface.run(
        tool('report.upsert_metric', { name: '增长率', mode: 'expr' }),
      ),
    ).rejects.toThrow('expr')
    await expect(
      got.surface.run(
        tool('report.upsert_metric', {
          name: '本期用电',
          mode: 'window_agg',
          table: 'energy_monthly',
          key: 'electricity',
        }),
      ),
    ).rejects.toThrow('agg')
  })

  /** 验证支持全部合法指标模式与聚合档位，并拒绝非法参数值。 */
  it('支持全部指标枚举，并拒绝无效档位与窗口', async () => {
    const got = harness()
    for (const agg of [
      'avg',
      'min',
      'max',
      'last',
      'first',
      'sum',
      'count',
      'delta',
    ]) {
      await got.surface.run(
        tool('report.upsert_metric', {
          name: `指标-${agg}`,
          mode: 'window_agg',
          table: 'energy',
          key: 'value',
          agg,
          anchor: 'latest',
        }),
      )
    }
    await got.surface.run(
      tool('report.upsert_metric', {
        name: '桶值',
        mode: 'at_bucket',
        table: 'energy',
        key: 'value',
        window: '1d',
      }),
    )
    await got.surface.run(
      tool('report.upsert_metric', {
        name: '表达式',
        mode: 'expr',
        expr: '{指标-sum} / 2',
      }),
    )
    await expect(
      got.surface.run(
        tool('report.upsert_metric', {
          name: '坏模式',
          mode: 'unknown',
        }),
      ),
    ).rejects.toThrow('mode')
    await expect(
      got.surface.run(
        tool('report.upsert_metric', {
          name: '坏聚合',
          mode: 'latest',
          table: 'energy',
          key: 'value',
          agg: 'median',
        }),
      ),
    ).rejects.toThrow('agg')
    await expect(
      got.surface.run(
        tool('report.upsert_metric', {
          name: '缺窗口',
          mode: 'at_bucket',
          table: 'energy',
          key: 'value',
        }),
      ),
    ).rejects.toThrow('window')
  })

  /** 验证可在当前光标处插入标题、指标引用、柱状图与数据表格节点。 */
  it('在当前光标插入普通正文和结构化数据节点', async () => {
    const got = harness()
    await got.surface.run(
      tool('report.insert_content', {
        kind: 'heading',
        text: '能耗分析',
        level: 2,
      }),
    )
    await got.surface.run(
      tool('report.insert_content', {
        kind: 'metric_ref',
        expression: '{本期用电}',
        precision: 1,
      }),
    )
    await got.surface.run(
      tool('report.insert_content', {
        kind: 'bar_chart',
        title: '逐月用电',
        table: 'energy_monthly',
        key: 'electricity',
        series_name: '用电量',
      }),
    )
    await got.surface.run(
      tool('report.insert_content', {
        kind: 'data_table',
        title: '明细',
        table: 'energy_monthly',
        key: 'electricity',
        limit: 50,
      }),
    )
    expect(got.inserted.map((node) => node.type)).toEqual([
      'heading',
      'metricRef',
      'dsChart',
      'dsTable',
    ])
    expect(got.inserted[2]?.attrs).toEqual(
      expect.objectContaining({ kind: 'bar', keys: ['electricity'] }),
    )
  })

  /** 验证支持插入段落、条件文本与折线图并拒绝未知内容类型。 */
  it('插入段落、条件文本与折线图，并拒绝未知内容类型', async () => {
    const got = harness()
    await got.surface.run(
      tool('report.insert_content', { kind: 'paragraph', text: '结论' }),
    )
    await got.surface.run(
      tool('report.insert_content', {
        kind: 'conditional_text',
        expression: "IF({达标}, '正常', '异常')",
      }),
    )
    await got.surface.run(
      tool('report.insert_content', {
        kind: 'line_chart',
        table: 'energy',
        key: 'value',
      }),
    )
    expect(got.inserted.map((node) => node.type)).toEqual([
      'paragraph',
      'condText',
      'dsChart',
    ])
    await expect(
      got.surface.run(tool('report.insert_content', { kind: 'video' })),
    ).rejects.toThrow('不认识')
  })

  /** 验证页面设置工具仅覆盖调用中显式提供的字段。 */
  it('页面设置只覆盖给出的字段', async () => {
    const got = harness()
    await got.surface.run(
      tool('report.set_page', {
        orientation: 'landscape',
        font_size_pt: 12,
        is_toc_enabled: true,
        watermark_text: '内部',
        margin_left_cm: 2.5,
      }),
    )
    expect(got.draft().page_json).toEqual({
      orientation: 'landscape',
      font_size_pt: 12,
      is_toc_enabled: true,
      watermark: { text: '内部' },
      margins_cm: { left: 2.5 },
    })
  })

  /** 验证页面工具支持全部页面配置项并支持清除水印。 */
  it('页面工具覆盖全部设置并能清除水印', async () => {
    const got = harness()
    for (const size of ['A4', 'A3', 'Letter', 'Legal']) {
      await got.surface.run(tool('report.set_page', { size }))
    }
    await got.surface.run(
      tool('report.set_page', {
        orientation: 'portrait',
        font_family: 'SimSun',
        page_header: '月度运行报告',
        page_footer: '第 {PAGE} 页',
        margin_top_cm: 2,
        margin_bottom_cm: 2,
        margin_right_cm: 2.5,
        watermark_text: '',
      }),
    )
    expect(got.draft().page_json).toEqual(
      expect.objectContaining({
        size: 'Legal',
        orientation: 'portrait',
        font_family: 'SimSun',
        watermark: null,
        margins_cm: { top: 2, bottom: 2, right: 2.5 },
      }),
    )
  })

  /** 验证拒绝空名称、错误类型、越界数值及未知工具调用。 */
  it('拒绝空模板名、错误类型、越界数字和未知工具', async () => {
    const got = harness()
    for (const call of [
      tool('report.set_template', { name: ' ' }),
      tool('report.set_template', { granularity: 'week' }),
      tool('report.set_template', { is_enabled: 'yes' }),
      tool('report.set_page', { size: 'B5' }),
      tool('report.set_page', { orientation: 'diagonal' }),
      tool('report.set_page', { font_size_pt: '12' }),
      tool('report.set_page', { font_size_pt: Number.POSITIVE_INFINITY }),
      tool('report.set_page', { font_size_pt: 0 }),
      tool('report.insert_content', {
        kind: 'heading',
        text: '标题',
        level: 2.5,
      }),
      tool('report.unknown'),
    ]) {
      await expect(got.surface.run(call)).rejects.toThrow()
    }
  })

  /** 验证校验和试算工具使用当前草稿并将试算结果回显到页面。 */
  it('校验和试算读取当前草稿并把试算结果显示在页面', async () => {
    const got = harness()
    await got.surface.run(tool('report.validate_draft'))
    await got.surface.run(tool('report.preview_draft', { period: '2026-08' }))
    expect(got.validate).toHaveBeenCalledWith(got.draft())
    expect(got.preview).toHaveBeenCalledWith('2026-08', got.draft())
    expect(got.shown).toEqual([previewResult])
  })

  /** 验证只读账号可以读取草稿与正文但不能执行修改操作。 */
  it('只读账号能读取草稿但不能修改', async () => {
    const got = harness(false)
    await expect(got.surface.run(tool('report.read_draft'))).resolves.toEqual(
      expect.objectContaining({ template_id: 'report-1' }),
    )
    await expect(
      got.surface.run(tool('report.read_content', { path: '0' })),
    ).resolves.toMatchObject({ text: '运行摘要' })
    await expect(
      got.surface.run(
        tool('report.replace_text', {
          path: '0',
          expected_text: '运行摘要',
          text: '替换',
        }),
      ),
    ).rejects.toThrow('不能修改')
    await expect(
      got.surface.run(tool('report.set_template', { name: '不该改' })),
    ).rejects.toThrow('不能修改')
  })
})
