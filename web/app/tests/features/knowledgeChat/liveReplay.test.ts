/** @fileoverview 校验历史会话回放对客户端工具回执结算、混合批次展开与可视化卡片恢复的契约。 */
import type { AssistantStep } from '@dt/contracts'
import { describe, expect, it } from 'vitest'
import { replayKnowledgeLog } from '@/features/knowledgeChat/liveReplay'
import {
  SEARCH_POINTS,
  WATCH_POINT,
  livePointOfStep,
} from '@/features/knowledgeChat/liveTools'
import {
  RENDER_CHART,
  RENDER_DIAGRAM,
  chartOfStep,
  diagramOfStep,
} from '@/features/knowledgeChat/visualTools'
import { LIVE_POINT, POINT, SOURCE_ID } from '@/testing/knowledgeLive'

const CREATED_AT = '2026-12-18T00:00:00Z' // 测试步骤默认创建时间

/**
 * 构造持久化形态的等待客户端执行批次步骤。
 * @param name 批次首个工具名
 * @param calls 批次内全部客户端调用项
 */
function batchClientStep(
  name: string,
  calls: readonly {
    call_id: string
    name: string
    arguments: Record<string, unknown>
  }[],
): AssistantStep {
  return {
    id: 'batch-1',
    message_id: 'm2',
    seq: 1,
    kind: 'client_tool',
    name,
    state: 'awaiting_client',
    input_json: { calls },
    output_json: null,
    error: null,
    started_at: null,
    ended_at: null,
    created_at: CREATED_AT,
  }
}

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
    expect(
      log.entries.filter((one) => one.step?.state === 'awaiting_client'),
    ).toHaveLength(0)
  })

  /** 验证非卡片类客户端工具按后续工具回执完成结算而不残留等待态。 */
  it('按后续回执结算点位检索与历史查询客户端工具并消除等待态', () => {
    const log = replayKnowledgeLog({
      messages: [
        { role: 'user', content_json: { text: '查1#冷机温度' }, steps: [] },
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              {
                id: 'c1',
                name: SEARCH_POINTS,
                args: { query: '1#冷机 温度' },
              },
              {
                id: 'c2',
                name: 'collect.query_history',
                args: { node_key: POINT.node_key },
              },
            ],
          },
          steps: [
            batchClientStep(SEARCH_POINTS, [
              {
                call_id: 'c1',
                name: SEARCH_POINTS,
                arguments: { query: '1#冷机 温度' },
              },
              {
                call_id: 'c2',
                name: 'collect.query_history',
                arguments: { node_key: POINT.node_key },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'c1',
            text: '{"mode":"hybrid","items":[]}',
          },
          steps: [],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'c2',
            text: '{"points":[{"ts":"2026-12-18T00:00:00Z","value":7.2}]}',
          },
          steps: [],
        },
        {
          role: 'assistant',
          content_json: { text: '已查到温度历史数据' },
          steps: [],
        },
      ],
    })

    const steps = log.entries
      .map((one) => one.step)
      .filter((one) => one !== undefined)
    expect(steps).toHaveLength(2)
    expect(steps[0]).toMatchObject({
      name: SEARCH_POINTS,
      state: 'succeeded',
      title: `${SEARCH_POINTS} 做完了`,
      input: { query: '1#冷机 温度' },
    })
    expect(steps[0]?.output).toContain('"mode":"hybrid"')
    expect(steps[1]).toMatchObject({
      name: 'collect.query_history',
      state: 'succeeded',
      title: 'collect.query_history 做完了',
    })
    expect(steps.filter((one) => one.state === 'awaiting_client')).toHaveLength(
      0,
    )
  })

  /** 验证用户取消的交互提问客户端工具按回执结算为已中止状态。 */
  it('按取消回执将 user.ask 客户端步骤结算为已中止状态', () => {
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [{ id: 'ask-1', name: 'user.ask', args: {} }],
          },
          steps: [
            batchClientStep('user.ask', [
              {
                call_id: 'ask-1',
                name: 'user.ask',
                arguments: { question: '请选择机组' },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'ask-1',
            text: JSON.stringify({ is_cancelled: true }),
          },
          steps: [],
        },
      ],
    })

    const steps = log.entries
      .map((one) => one.step)
      .filter((one) => one !== undefined)
    expect(steps).toHaveLength(1)
    expect(steps[0]?.state).toBe('aborted')
  })

  /** 验证卡片工具在前、普通工具在后的混合批次同时保留卡片与已结算普通步骤。 */
  it('混合批次中卡片工具在前时同时恢复卡片与非卡片已结算步骤', () => {
    const diagramPayload = JSON.stringify({
      kind: 'diagram.mermaid.v1',
      title: '排查路径',
      code: 'flowchart TD\n  A["开始"] --> B["结束"]',
      diagram_type: 'flowchart-v2',
    })
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              { id: 'c1', name: RENDER_DIAGRAM, args: { title: '排查路径' } },
              { id: 'c2', name: SEARCH_POINTS, args: { query: '冷冻水 温度' } },
            ],
          },
          steps: [
            batchClientStep(RENDER_DIAGRAM, [
              {
                call_id: 'c1',
                name: RENDER_DIAGRAM,
                arguments: { title: '排查路径' },
              },
              {
                call_id: 'c2',
                name: SEARCH_POINTS,
                arguments: { query: '冷冻水 温度' },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: { tool_call_id: 'c1', text: diagramPayload },
          steps: [],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'c2',
            text: '{"mode":"keyword","items":[]}',
          },
          steps: [],
        },
      ],
    })

    const steps = log.entries
      .map((one) => one.step)
      .filter((one) => one !== undefined)
    const diagrams = steps
      .map((one) => diagramOfStep(one))
      .filter((one) => one !== null)
    const searches = steps.filter((one) => one.name === SEARCH_POINTS)

    expect(diagrams).toHaveLength(1)
    expect(searches).toHaveLength(1)
    expect(searches[0]?.state).toBe('succeeded')
    expect(steps.filter((one) => one.state === 'awaiting_client')).toHaveLength(
      0,
    )
  })

  /** 验证普通工具在前、卡片工具在后的混合批次不残留等待态且不重复生成卡片。 */
  it('混合批次中非卡片工具在前时结算普通步骤且仅生成一张可视化卡片', () => {
    const diagramPayload = JSON.stringify({
      kind: 'diagram.mermaid.v1',
      title: '启动流程',
      code: 'flowchart TD\n  A["预检"] --> B["运行"]',
      diagram_type: 'flowchart-v2',
    })
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              { id: 'c1', name: SEARCH_POINTS, args: { query: '冷冻水 温度' } },
              { id: 'c2', name: RENDER_DIAGRAM, args: { title: '启动流程' } },
            ],
          },
          steps: [
            batchClientStep(SEARCH_POINTS, [
              {
                call_id: 'c1',
                name: SEARCH_POINTS,
                arguments: { query: '冷冻水 温度' },
              },
              {
                call_id: 'c2',
                name: RENDER_DIAGRAM,
                arguments: { title: '启动流程' },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'c1',
            text: '{"mode":"hybrid","items":[]}',
          },
          steps: [],
        },
        {
          role: 'tool',
          content_json: { tool_call_id: 'c2', text: diagramPayload },
          steps: [],
        },
      ],
    })

    const steps = log.entries
      .map((one) => one.step)
      .filter((one) => one !== undefined)
    const diagrams = steps
      .map((one) => diagramOfStep(one))
      .filter((one) => one !== null)
    const diagramSteps = steps.filter((one) => one.name === RENDER_DIAGRAM)
    const searches = steps.filter((one) => one.name === SEARCH_POINTS)

    expect(diagrams).toHaveLength(1)
    expect(diagramSteps).toHaveLength(1)
    expect(searches).toHaveLength(1)
    expect(searches[0]?.state).toBe('succeeded')
    expect(steps.filter((one) => one.state === 'awaiting_client')).toHaveLength(
      0,
    )
  })

  /** 验证卡片工具执行失败时保留失败步骤与错误原因且不生成卡片。 */
  it('卡片工具回执失败时保留失败步骤与原因且不渲染卡片', () => {
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              { id: 'c-fail', name: RENDER_DIAGRAM, args: { title: '异常图' } },
            ],
          },
          steps: [
            batchClientStep(RENDER_DIAGRAM, [
              {
                call_id: 'c-fail',
                name: RENDER_DIAGRAM,
                arguments: { title: '异常图' },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'c-fail',
            text: '失败：Mermaid 语法校验未通过',
          },
          steps: [],
        },
      ],
    })

    const steps = log.entries
      .map((one) => one.step)
      .filter((one) => one !== undefined)
    expect(
      steps.map((one) => diagramOfStep(one)).filter((one) => one !== null),
    ).toHaveLength(0)
    expect(steps).toHaveLength(1)
    expect(steps[0]).toMatchObject({
      name: RENDER_DIAGRAM,
      state: 'failed',
      error: 'Mermaid 语法校验未通过',
    })
  })

  /** 验证点位标识与调用参数不匹配的实时点位回执不会被透传成实时卡片。 */
  it('实时点位回执与调用参数的 node_key 不一致时不生成实时卡片', () => {
    const spoofed = {
      ...LIVE_POINT,
      node_key: `${SOURCE_ID}:other_point`,
    }
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              {
                id: 'c-watch',
                name: WATCH_POINT,
                args: { node_key: POINT.node_key },
              },
            ],
          },
          steps: [
            batchClientStep(WATCH_POINT, [
              {
                call_id: 'c-watch',
                name: WATCH_POINT,
                arguments: { node_key: POINT.node_key },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'c-watch',
            text: JSON.stringify(spoofed),
          },
          steps: [],
        },
      ],
    })

    const liveCards = log.entries
      .map((one) => (one.step ? livePointOfStep(one.step) : null))
      .filter((one) => one !== null)
    expect(liveCards).toHaveLength(0)
  })

  /** 验证尚无工具回执的等待态客户端调用与跨轮非卡片步骤在回放中保持原状。 */
  it('未收到工具回执或跨轮阻断时保留等待态步骤并原样保留模型步骤', () => {
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              { id: 'c-wait', name: RENDER_CHART, args: { title: '待生成图' } },
              { id: 'c-bad', name: RENDER_CHART, args: { title: '损坏图' } },
            ],
          },
          steps: [
            {
              id: 'm-1',
              message_id: 'm2',
              seq: 0,
              kind: 'model',
              name: 'model',
              state: 'succeeded',
              input_json: null,
              output_json: null,
              error: null,
              started_at: null,
              ended_at: null,
              created_at: CREATED_AT,
            },
            batchClientStep(RENDER_CHART, [
              {
                call_id: 'c-wait',
                name: RENDER_CHART,
                arguments: { title: '待生成图' },
              },
              {
                call_id: 'c-bad',
                name: RENDER_CHART,
                arguments: { title: '损坏图' },
              },
            ]),
          ],
        },
        {
          role: 'tool',
          content_json: { tool_call_id: 'c-bad', text: '失败：数据为空' },
          steps: [],
        },
        {
          role: 'user',
          content_json: { text: '换个问题' },
          steps: [],
        },
      ],
    })

    const steps = log.entries
      .map((one) => one.step)
      .filter((one) => one !== undefined)
    expect(steps.some((one) => one.kind === 'model')).toBe(true)
    expect(
      steps.filter(
        (one) => one.name === RENDER_CHART && one.state === 'awaiting_client',
      ),
    ).toHaveLength(1)
    expect(
      steps.filter(
        (one) => one.name === RENDER_CHART && one.state === 'failed',
      ),
    ).toHaveLength(1)
    expect(
      steps.map((one) => chartOfStep(one)).filter((one) => one !== null),
    ).toHaveLength(0)
  })
})
