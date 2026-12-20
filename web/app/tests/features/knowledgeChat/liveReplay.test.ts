/** @fileoverview 校验历史会话回放对流程图与数据图表卡片的恢复契约。 */
import { describe, expect, it } from 'vitest'
import { replayKnowledgeLog } from '@/features/knowledgeChat/liveReplay'
import {
  RENDER_CHART,
  RENDER_DIAGRAM,
  chartOfStep,
  diagramOfStep,
} from '@/features/knowledgeChat/visualTools'

/** 验证历史对话日志对可视化工具回执的卡片恢复行为。 */
describe('replayKnowledgeLog', () => {
  /** 验证回放日志从已落库回执恢复流程图与图表卡片并折叠等待占位步骤。 */
  it('从已落库工具回执恢复流程图卡片与数据图表卡片并折叠等待态占位', () => {
    const diagramPayload = JSON.stringify({
      kind: 'diagram.mermaid.v1',
      title: '冷机喘振应急处置',
      code: 'flowchart TD\n  A["告警"] --> B["开旁通"]',
      diagram_type: 'flowchart-v2',
    })
    const chartPayload = JSON.stringify({
      kind: 'chart.echarts.v1',
      title: '近3日功率对比',
      chart_type: 'bar',
      categories: ['12-11', '12-12', '12-13'],
      series: [{ name: '2#冷机', unit: 'kW', values: [245, 260, 108] }],
    })

    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'user',
          content_json: { text: '画图并分析' },
          steps: [],
        },
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              {
                id: 'c-diag',
                name: RENDER_DIAGRAM,
                args: { title: '冷机喘振应急处置' },
              },
              {
                id: 'c-chart',
                name: RENDER_CHART,
                args: { title: '近3日功率对比' },
              },
            ],
          },
          steps: [
            {
              id: 's1',
              message_id: 'm2',
              seq: 1,
              kind: 'client_tool',
              name: RENDER_DIAGRAM,
              state: 'awaiting_client',
              input_json: {},
              output_json: null,
              error: null,
              started_at: null,
              ended_at: null,
              created_at: '2026-12-18T00:00:00Z',
            },
            {
              id: 's2',
              message_id: 'm2',
              seq: 2,
              kind: 'client_tool',
              name: RENDER_CHART,
              state: 'awaiting_client',
              input_json: {},
              output_json: null,
              error: null,
              started_at: null,
              ended_at: null,
              created_at: '2026-12-18T00:00:00Z',
            },
          ],
        },
        {
          role: 'tool',
          content_json: { tool_call_id: 'c-diag', text: diagramPayload },
          steps: [],
        },
        {
          role: 'tool',
          content_json: { tool_call_id: 'c-chart', text: chartPayload },
          steps: [],
        },
      ],
    })

    const diagrams = log.entries
      .map((one) => (one.step ? diagramOfStep(one.step) : null))
      .filter((one) => one !== null)
    const charts = log.entries
      .map((one) => (one.step ? chartOfStep(one.step) : null))
      .filter((one) => one !== null)

    expect(diagrams).toHaveLength(1)
    expect(diagrams[0]?.title).toBe('冷机喘振应急处置')
    expect(charts).toHaveLength(1)
    expect(charts[0]?.title).toBe('近3日功率对比')
  })
})
