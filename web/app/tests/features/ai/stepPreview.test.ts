/**
 * @fileoverview 校验步骤入参与产出的预览摊平、图片识别及工具结果摘要展示规则。
 */
import { describe, expect, it } from 'vitest'

import {
  MAX_KEYS,
  inputPreview,
  isImageOutput,
  outputPreview,
  outputDisplay,
  toolOutputPreview,
  toolOutputSummary,
} from '@/features/ai/stepPreview'

/** 测试入参预览的摊平、截断与异常容错规则。 */
describe('入参摊平', () => {
  /** 验证空入参或非对象入参返回 null。 */
  it('没有入参给 null，不是一张空表', () => {
    expect(inputPreview(undefined)).toBeNull()
    expect(inputPreview({})).toBeNull()
    expect(inputPreview([1, 2])).toBeNull()
  })

  /** 验证字符串值保留原文且不添加额外引号。 */
  it('裸串不套引号', () => {
    expect(inputPreview({ node_id: 'n-1' })).toEqual({ node_id: 'n-1' })
  })

  /** 验证嵌套对象值序列化为单行 JSON。 */
  it('嵌套的值摊成一行 JSON', () => {
    expect(inputPreview({ geometry: { x: 1 } })).toEqual({
      geometry: '{"x":1}',
    })
  })

  /** 验证超长入参值被截断并附带提示。 */
  it('超长的值截断并说出来', () => {
    const flat = inputPreview({ text: '点'.repeat(900) })
    const value = flat?.text ?? ''
    expect(value.length).toBeLessThan(900)
    expect(value).toContain('已截断')
  })

  /** 验证无法展开的循环引用值给出可读提示。 */
  it('展不开的值说一句话，不让整张卡片空着', () => {
    const looped: Record<string, unknown> = {}
    looped.self = looped
    const flat = inputPreview({ node: looped })
    expect(flat?.node).toContain('无法展开此值')
  })

  /** 验证超出键数上限时显式统计未展示项数。 */
  it('键太多时多出来的被数出来，不是悄悄没了', () => {
    const given: Record<string, number> = {}
    for (let at = 0; at < MAX_KEYS + 3; at += 1) given[`k${at}`] = at
    const flat = inputPreview(given)
    expect(Object.keys(flat ?? {})).toHaveLength(MAX_KEYS + 1)
    expect(Object.values(flat ?? {}).join()).toContain('另有 3 项未摊开')
  })
})

/** 测试产出预览的解包、图片过滤与截断规则。 */
describe('产出摊平', () => {
  /** 验证带 body 外壳的产出被提取为正文内容。 */
  it('落库时包的那层 body 壳被剥掉', () => {
    expect(outputPreview({ body: '命中 3 条' })).toBe('命中 3 条')
  })

  /** 验证普通对象产出被序列化为文本预览。 */
  it('没包壳的产出照样画得出来', () => {
    expect(outputPreview({ count: 3 })).toBe('{"count":3}')
  })

  /** 验证图片数据 URI 不作为文本产出返回。 */
  it('截图不当成文本产出', () => {
    expect(outputPreview('data:image/png;base64,AAAA')).toBeNull()
  })

  /** 验证空产出返回 null。 */
  it('空的产出给 null', () => {
    expect(outputPreview(undefined)).toBeNull()
    expect(outputPreview(null)).toBeNull()
    expect(outputPreview('')).toBeNull()
  })

  /** 验证超长产出文本被截断并附带提示。 */
  it('超长产出截断并说出来', () => {
    const text = outputPreview({ body: '位'.repeat(5000) }) ?? ''
    expect(text.length).toBeLessThan(5000)
    expect(text).toContain('已截断')
  })
})

/** 测试图片数据 URI 的识别规则。 */
describe('认图', () => {
  /** 验证仅将 data:image/ 前缀的字符串识别为图片产出。 */
  it('只认 data:image/ 开头的', () => {
    expect(isImageOutput('data:image/png;base64,AA')).toBe(true)
    expect(isImageOutput('data:text/plain;base64,AA')).toBe(false)
    expect(isImageOutput({ url: 'data:image/png' })).toBe(false)
  })
})

/** 测试工具产出的摘要、表格排版与截断展示规则。 */
describe('工具产出展示', () => {
  /** 验证展示载体保留完整回执信息并忽略截图与空内容。 */
  it('展示载体读取完整回执，截图与空内容不生成载体', () => {
    const raw = {
      items: Array.from({ length: 20 }, (_, at) => ({
        id: `p${at}`,
        name: '温度',
      })),
      metadata: { next_page: 2 },
    }
    expect(outputDisplay(raw).displaySummary).toBe('返回 20 条结果')
    expect(outputDisplay(raw).displayOutput).toContain(
      '`metadata.next_page`: 2',
    )
    expect(outputDisplay({ body: '完成' })).toEqual({
      displayOutput: '完成',
      displaySummary: '完成',
    })
    expect(outputDisplay(undefined)).toEqual({})
    expect(outputDisplay('')).toEqual({})
    expect(outputDisplay('  \n')).toEqual({})
    expect(outputDisplay('data:image/png;base64,AA')).toEqual({})
  })

  /** 验证陈旧标记与分页信息在长正文前展示且不改变原预览契约。 */
  it('正文旁的陈旧状态与分页信息保留且先于长正文，原预览仍沿用剥壳契约', () => {
    const raw = {
      body: '长正文'.repeat(1_000),
      warnings: ['陈旧'],
      is_stale: true,
      has_more: true,
      next_page: 2,
    }
    const shown = outputDisplay(raw).displayOutput ?? ''
    expect(shown).toContain('陈旧')
    expect(shown).toContain('`is_stale`: true')
    expect(shown).toContain('`has_more`: true')
    expect(shown).toContain('`next_page`: 2')
    expect(shown.indexOf('next_page')).toBeLessThan(shown.indexOf('长正文'))
    expect(shown).toContain('未展示')
    expect(outputPreview(raw)).toBe(outputPreview({ body: raw.body }))
  })
  /** 验证 JSON 对象展开为键值列表并保留假值与空值。 */
  it('旧 JSON 对象展开为键值，同时保留零值与空值', () => {
    expect(toolOutputPreview('{"count":0,"ok":false,"next_page":null}')).toBe(
      '- `next_page`: null\n- `count`: 0\n- `ok`: false',
    )
  })

  /** 验证同形对象列表渲染为单表头表格。 */
  it('同形列表只展示一次字段表头', () => {
    const text = toolOutputPreview(
      '{"items":[{"id":"p1","name":"温度"},{"id":"p2","name":"压力"}]}',
    )
    expect(text).toContain('| id | name |')
    expect(text).toContain('| p1 | 温度 |')
    expect(text).toContain('| p2 | 压力 |')
    expect(text?.match(/\| id \| name \|/g)).toHaveLength(1)
    expect(text).not.toContain('"id"')
  })

  /** 验证字段与值中的 Markdown 特殊字符保持原样显示。 */
  it('字段与字面值中的 Markdown 标记保留原文', () => {
    expect(
      toolOutputPreview('[{"node_key":"src:KY_DC_5","name":"**泵**"}]'),
    ).toContain('| `src:KY_DC_5` | `**泵**` |')
    expect(toolOutputPreview('{"name":"[泵](https://example.com)"}')).toBe(
      '- `name`: `[泵](https://example.com)`',
    )
  })

  /** 验证分页与警告信息先于长列表展示并标注截断。 */
  it('分页与警告先于长列表展示且超长结果明确标注', () => {
    const raw = JSON.stringify({
      items: Array.from({ length: 20 }, (_, at) => ({
        id: `p${at}`,
        description: '测量值'.repeat(60),
      })),
      metadata: { page: 1, total: 100, has_more: true, next_page: 2 },
      warnings: ['只查询了第一页'],
    })
    const text = toolOutputPreview(raw) ?? ''
    expect(text).toContain('`metadata.page`: 1')
    expect(text).toContain('`metadata.next_page`: 2')
    expect(text.indexOf('metadata.next_page')).toBeLessThan(
      text.indexOf('items'),
    )
    expect(text.indexOf('只查询了第一页')).toBeLessThan(text.indexOf('items'))
    expect(text).toContain('未展示')
    expect(text.length).toBeLessThan(1_650)
  })

  /** 验证现成文本与无法解析的截断字符串保持原文。 */
  it('新文本与无法解析的旧截断结果保持原样', () => {
    const text = 'has_more: true\n\n| id | name |\n| --- | --- |\n| 1 | 泵 |'
    expect(toolOutputPreview(text)).toBe(text)
    expect(toolOutputPreview('{"items":[已截断')).toBe('{"items":[已截断')
  })

  /** 验证紧凑 Markdown 长表按完整行截断并保留分页信息。 */
  it('新紧凑 Markdown 长表按完整行截断并保留前置分页状态', () => {
    const text = [
      'has_more: true',
      'next_page: 2',
      '',
      '| id | name | description |',
      '| --- | --- | --- |',
      ...Array.from(
        { length: 20 },
        (_, at) => `| point-${at + 1} | 温度 | ${'测量值'.repeat(25)} |`,
      ),
    ].join('\n')
    expect(text.length).toBeGreaterThan(1_500)
    const shown = toolOutputPreview(text) ?? ''
    const rows = shown.split('\n').filter((line) => line.startsWith('| '))
    expect(shown).toContain('has_more: true\nnext_page: 2')
    expect(rows.length).toBeGreaterThan(2)
    expect(
      rows.every((line) => line.endsWith(' |') && line.split('|').length === 5),
    ).toBe(true)
    expect(shown).toContain('已截断')
    expect(shown.length).toBeLessThan(1_650)
  })

  /** 验证空内容返回 null 且空对象与空数组返回明确提示。 */
  it('空内容不生成产出，空容器有明确提示', () => {
    expect(toolOutputPreview(undefined)).toBeNull()
    expect(toolOutputPreview('')).toBeNull()
    expect(toolOutputPreview('{}')).toBe('返回空对象')
    expect(toolOutputPreview('[]')).toBe('返回 0 条结果')
    expect(toolOutputPreview('   \n')).toBeNull()
    expect(toolOutputPreview('data:image/png;base64,AA')).toBeNull()
  })

  /** 验证折叠概要按列表条数或有界首行生成。 */
  it('折叠概要为列表条数，正文概要只取有界首行', () => {
    expect(toolOutputSummary('{"items":[{"id":"1"},{"id":"2"}]}')).toBe(
      '返回 2 条结果',
    )
    expect(toolOutputSummary('查询成功\n这是详情')).toBe('查询成功')
    expect(toolOutputSummary('点'.repeat(200))?.length).toBeLessThan(100)
    expect(toolOutputSummary(undefined)).toBeNull()
    expect(toolOutputSummary('')).toBeNull()
    expect(toolOutputSummary('  \n')).toBeNull()
    expect(toolOutputSummary('[]')).toBe('返回 0 条结果')
    expect(toolOutputSummary('{"count":3}')).toBe('count: 3')
  })

  /** 验证常见标量值完整保留且不带多余 JSON 外壳。 */
  it.each(['0', 'false', 'null', '"设备"'])(
    '标量 %s 不丢失、不套 JSON 外壳',
    (text) => {
      expect(toolOutputPreview(text)).toBe(text === '"设备"' ? '设备' : text)
    },
  )

  /** 验证嵌套对象展开字段路径且混合列表完整保留各项内容。 */
  it('嵌套对象展开字段路径，混合列表按项保留完整内容', () => {
    const text =
      toolOutputPreview(
        '{"config":{"empty":{},"source":{"address":{"host":"127.0.0.1"}}},"items":[0,false,null,{"name":"中文🌡️","tags":["热水"]}]}',
      ) ?? ''
    expect(text).toContain('`config.empty`: {}')
    expect(text).toContain('`config.source.address`: {"host":"127.0.0.1"}')
    expect(text).toContain('`items[1]`: 0')
    expect(text).toContain('`items[2]`: false')
    expect(text).toContain('`items[3]`: null')
    expect(text).toContain('中文🌡️')
    expect(text).toContain('热水')
  })

  /** 验证不适合共用表头的列表退回键值文本展示。 */
  it.each([
    '[]',
    '[{}]',
    '[{"id":"1"},{"name":"泵"}]',
    '[{"name":"A|B"}]',
    '[{"name":"上行\\n下行"}]',
    '[{"config":{"enabled":true}}]',
  ])('不能安全共用表头的列表 %s 退回键值正文', (text) => {
    expect(toolOutputPreview(text)).not.toContain('| --- |')
  })

  /** 验证列表条数、字段数及纯文本长度超出上限时明确提示。 */
  it('列表与字段上限明确计数，纯文本仍有展示上限', () => {
    const items = Array.from({ length: MAX_KEYS + 2 }, (_, at) => at)
    expect(toolOutputPreview(JSON.stringify(items))).toContain(
      '另有 2 条未展示',
    )
    const fields = Object.fromEntries(items.map((at) => [`k${at}`, at]))
    expect(toolOutputPreview(JSON.stringify(fields))).toContain(
      '另有 2 个字段未展示',
    )
    expect(toolOutputPreview(JSON.stringify([fields]))).not.toContain('| --- |')
    const text = toolOutputPreview('点'.repeat(5_000)) ?? ''
    expect(text.length).toBeLessThan(1_650)
    expect(text).toContain('已截断')
    expect(toolOutputPreview(JSON.stringify('点'.repeat(5_000)))).toContain(
      '未展示',
    )
  })
})
