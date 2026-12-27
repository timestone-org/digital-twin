/** @fileoverview 校验流程图与数据图表客户端工具的入参校验、报错提示与回执解析契约。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  validateMermaidCode: vi.fn(),
}))

vi.mock('@/features/knowledgeChat/mermaidRender', () => ({
  validateMermaidCode: mocks.validateMermaidCode,
}))

import {
  RENDER_CHART,
  RENDER_DIAGRAM,
  chartOfStep,
  diagramOfStep,
  parseChartArtifact,
  parseDiagramArtifact,
  runVisualTool,
} from '@/features/knowledgeChat/visualTools'

beforeEach(() => {
  mocks.validateMermaidCode.mockReset()
})

/** 验证流程图客户端工具的校验与回执解析行为。 */
describe('runVisualTool - diagram.render', () => {
  /** 验证去除围栏并校验通过后产出可恢复的流程图回执。 */
  it('自动剥离围栏并在校验通过后返回结构化回执', async () => {
    mocks.validateMermaidCode.mockResolvedValue({ diagramType: 'flowchart-v2' })
    const raw = await runVisualTool({
      call_id: 'd1',
      name: RENDER_DIAGRAM,
      arguments: {
        title: '冷机喘振处置',
        code: '```mermaid\nflowchart TD\n  A["监测"] --> B["停机"]\n```',
      },
    })
    const parsed = parseDiagramArtifact(raw)
    expect(parsed).toEqual({
      kind: 'diagram.mermaid.v1',
      title: '冷机喘振处置',
      code: 'flowchart TD\n  A["监测"] --> B["停机"]',
      diagram_type: 'flowchart-v2',
    })
    expect(
      diagramOfStep({
        kind: 'client_tool',
        name: RENDER_DIAGRAM,
        state: 'succeeded',
        title: '冷机喘振处置',
        error: null,
        output: raw,
      }),
    ).toEqual(parsed)
  })

  /** 验证流程图语法错误时抛出带排错提示的可恢复异常。 */
  it('语法校验失败时返回含排错提示的可恢复错误', async () => {
    mocks.validateMermaidCode.mockRejectedValue(
      new Error('Parse error on line 2: unexpected token'),
    )
    await expect(
      runVisualTool({
        call_id: 'd2',
        name: RENDER_DIAGRAM,
        arguments: {
          title: '异常图',
          code: 'flowchart TD\n  A[冷机(2#)] --> B',
        },
      }),
    ).rejects.toThrow('英文双引号')
  })
})

/** 验证数据图表客户端工具的结构与数值校验行为。 */
describe('runVisualTool - chart.render', () => {
  /** 验证双纵轴折柱图回执保留缺失值并可被步骤解析恢复。 */
  it('校验双 Y 轴折柱图并支持缺失 null 与回执恢复', async () => {
    const raw = await runVisualTool({
      call_id: 'c1',
      name: RENDER_CHART,
      arguments: {
        title: '电耗与室外温度',
        chart_type: 'line_bar',
        categories: ['12-11', '12-12', '12-13'],
        y_axes: [
          { name: '电量', unit: 'kWh' },
          { name: '温度', unit: '℃' },
        ],
        series: [
          {
            name: '日用电量',
            type: 'bar',
            y_axis_index: 0,
            values: [5000, null, 4800],
          },
          {
            name: '室外温度',
            type: 'line',
            y_axis_index: 1,
            values: [18.2, 19.5, 14.1],
          },
        ],
      },
    })
    const parsed = parseChartArtifact(raw)
    expect(parsed?.kind).toBe('chart.echarts.v1')
    expect(parsed?.series[0]?.values).toEqual([5000, null, 4800])
    expect(
      chartOfStep({
        kind: 'client_tool',
        name: RENDER_CHART,
        state: 'succeeded',
        title: '电耗与室外温度',
        error: null,
        output: raw,
      }),
    ).toEqual(parsed)
  })

  /** 验证序列长度不匹配或包含非有限数值时拒绝执行。 */
  it('拒绝长度不齐或包含非有限数值的序列', async () => {
    await expect(
      runVisualTool({
        call_id: 'c2',
        name: RENDER_CHART,
        arguments: {
          title: '错误图',
          chart_type: 'line',
          categories: ['A', 'B'],
          series: [{ name: 'S1', values: [1] }],
        },
      }),
    ).rejects.toThrow('长度必须与 categories')

    await expect(
      runVisualTool({
        call_id: 'c3',
        name: RENDER_CHART,
        arguments: {
          title: '错误图',
          chart_type: 'line',
          categories: ['A'],
          series: [{ name: 'S1', values: [Number.NaN] }],
        },
      }),
    ).rejects.toThrow('有限数字')

    await expect(
      runVisualTool({
        call_id: 'c3b',
        name: RENDER_CHART,
        arguments: {
          title: '错误图',
          chart_type: 'radar',
          categories: ['A'],
          series: [{ name: 'S1', values: [1] }],
        },
      }),
    ).rejects.toThrow('重调 chart.render')

    await expect(
      runVisualTool({
        call_id: 'c3c',
        name: RENDER_CHART,
        arguments: {
          title: '错误图',
          chart_type: 'line',
          categories: [],
          series: [{ name: 'S1', values: [] }],
        },
      }),
    ).rejects.toThrow('重调 chart.render')

    await expect(
      runVisualTool({
        call_id: 'c3d',
        name: RENDER_CHART,
        arguments: {
          title: '错误图',
          chart_type: 'line',
          categories: ['A'],
          series: [],
        },
      }),
    ).rejects.toThrow('重调 chart.render')

    await expect(
      runVisualTool({
        call_id: 'c4',
        name: 'visual.unknown',
        arguments: {},
      }),
    ).rejects.toThrow('不支持')

    expect(parseDiagramArtifact('invalid-json')).toBeNull()
    expect(parseDiagramArtifact(JSON.stringify({ kind: 'other' }))).toBeNull()
    expect(parseChartArtifact('invalid-json')).toBeNull()
    expect(parseChartArtifact(JSON.stringify({ kind: 'other' }))).toBeNull()
  })

  /** 验证相同步骤在高频重渲染中复用流程图与图表产物引用且不重复 JSON.parse。 */
  it('按步骤引用缓存流程图与图表产物，重复调用不重新反序列化', () => {
    const diagramStep = {
      kind: 'client_tool' as const,
      name: RENDER_DIAGRAM,
      state: 'succeeded' as const,
      title: '流程图',
      error: null,
      output: JSON.stringify({
        kind: 'diagram.mermaid.v1',
        title: '流程图',
        code: 'flowchart TD\n  A --> B',
        diagram_type: 'flowchart',
      }),
    }
    const chartStep = {
      kind: 'client_tool' as const,
      name: RENDER_CHART,
      state: 'succeeded' as const,
      title: '折线图',
      error: null,
      output: JSON.stringify({
        kind: 'chart.echarts.v1',
        title: '折线图',
        chart_type: 'line',
        categories: ['08:00', '09:00'],
        series: [{ name: '负荷', values: [10, 20] }],
      }),
    }
    const parseSpy = vi.spyOn(JSON, 'parse')
    try {
      const d1 = diagramOfStep(diagramStep)
      const d2 = diagramOfStep(diagramStep)
      expect(d1).not.toBeNull()
      expect(d2).toBe(d1)

      const c1 = chartOfStep(chartStep)
      const c2 = chartOfStep(chartStep)
      expect(c1).not.toBeNull()
      expect(c2).toBe(c1)
      expect(parseSpy).toHaveBeenCalledTimes(2)
      expect(chartOfStep(diagramStep)).toBeNull()
      expect(diagramOfStep(chartStep)).toBeNull()
    } finally {
      parseSpy.mockRestore()
    }
  })
})
