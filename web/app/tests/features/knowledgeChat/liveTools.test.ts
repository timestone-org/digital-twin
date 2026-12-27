/** @fileoverview 验证实时点位工具校验、元数据最小化与卡片回执恢复行为。 */
import { ref } from 'vue'
import { emptyLog, type ChatEntry } from '@/features/ai/conversationLog'
import type { RunState } from '@/features/ai/conversationSender'
import { createKnowledgeSender } from '@/features/knowledgeChat/sender'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as collect from '@/api/collect'
import { BizError } from '@/api/client'
import * as search from '@/api/collectSearch'
import {
  livePointOfStep,
  parseLivePoint,
  resolveLivePoint,
  runLiveTool,
  SEARCH_POINTS,
  WATCH_POINT,
} from '@/features/knowledgeChat/liveTools'
import { replayKnowledgeLog } from '@/features/knowledgeChat/liveReplay'
import {
  LIVE_POINT,
  POINT,
  POINT_PAGE,
  SOURCE,
  SOURCE_ID,
} from '@/testing/knowledgeLive'
vi.mock('@/api/collect', () => ({ getSource: vi.fn(), listPoints: vi.fn() }))
vi.mock('@/api/collectSearch', () => ({ searchCollectPoints: vi.fn() }))
beforeEach(() => {
  vi.mocked(collect.getSource).mockResolvedValue(SOURCE)
  vi.mocked(collect.listPoints).mockResolvedValue(POINT_PAGE)
})
afterEach(() => vi.resetAllMocks())

// 包含特殊字符的点位编码样例。
const SPECIAL_POINT_CODES = [
  'RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ',
  'ns=2;s=RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ',
  'Plant/Pump[1]?frequency=actual',
  '#pressure',
  '../x',
]

/** 验证含特殊字符的完整点位编码可被正确解析。 */
it.each(SPECIAL_POINT_CODES)(
  'resolves a point with its complete special-character code: %s',
  async (code) => {
    const nodeKey = `${SOURCE_ID}:${code}`
    vi.mocked(collect.listPoints).mockResolvedValue({
      ...POINT_PAGE,
      items: [{ ...POINT, code, node_key: nodeKey }],
    })
    expect(await resolveLivePoint(nodeKey)).toEqual({
      ...LIVE_POINT,
      node_key: nodeKey,
    })
    expect(collect.listPoints).toHaveBeenCalledWith(
      { sourceId: SOURCE_ID, q: code, page: 1, size: 200 },
      undefined,
    )
  },
)

/** 验证含特殊字符的卡片回执可被完整恢复。 */
it.each(SPECIAL_POINT_CODES)(
  'restores a card receipt with its complete special-character code: %s',
  (code) => {
    const receipt = { ...LIVE_POINT, node_key: `${SOURCE_ID}:${code}` }
    expect(parseLivePoint(JSON.stringify(receipt))).toEqual(receipt)
  },
)

/** 验证打开真实点位时不透传端点或凭据信息。 */
it('opens a real point without forwarding endpoint or credentials', async () => {
  const raw = await runLiveTool({
    call_id: '1',
    name: WATCH_POINT,
    arguments: { node_key: POINT.node_key },
  })
  expect(parseLivePoint(raw)).toEqual(LIVE_POINT)
  expect(raw).not.toContain('private-')
  expect(raw).not.toContain('value')
})
/** 验证打开 PLC 点位时保留数据源身份与协议信息。 */
it('opens a PLC point with its source identity and protocol', async () => {
  vi.mocked(collect.getSource).mockResolvedValue({
    ...SOURCE,
    protocol: 'modbus_tcp',
    endpoint: 'modbus.tcp://private-device:502',
  })
  const raw = await runLiveTool({
    call_id: 'plc',
    name: WATCH_POINT,
    arguments: { node_key: POINT.node_key },
  })
  expect(parseLivePoint(raw)).toMatchObject({
    source_id: SOURCE_ID,
    source_name: SOURCE.name,
    source_protocol: 'modbus_tcp',
  })
  expect(raw).not.toContain('private-device')
})
/** 验证非法点位标识在发起请求前被拒绝。 */
it.each([
  '',
  '../../internal',
  `${SOURCE_ID}:`,
  `${SOURCE_ID}:temperature:raw`,
  `${SOURCE_ID}:with space`,
  `${SOURCE_ID}:with\nnewline`,
  `${SOURCE_ID}:temperature\u007f`,
  `${SOURCE_ID}:${'x'.repeat(65)}`,
])('rejects invalid point identity %s before HTTP', async (key) => {
  await expect(resolveLivePoint(key)).rejects.toThrow('身份')
  expect(collect.getSource).not.toHaveBeenCalled()
})
/** 验证关键词候选结果不会被误判为精确点位匹配。 */
it('does not confuse a keyword candidate with the exact identity', async () => {
  vi.mocked(collect.listPoints).mockResolvedValue({
    ...POINT_PAGE,
    items: [{ ...POINT, node_key: `${SOURCE_ID}:temp2` }],
  })
  await expect(resolveLivePoint(POINT.node_key)).rejects.toThrow('不存在')
})
/** 验证数据源归属与请求点位不一致时被拒绝。 */
it('rejects a source response that does not own the requested point', async () => {
  vi.mocked(collect.getSource).mockResolvedValue({
    ...SOURCE,
    id: '00000000-0000-4000-8000-000000000099',
  })
  await expect(resolveLivePoint(POINT.node_key)).rejects.toThrow('数据源身份')
})
/** 验证数据源未启用或无采集权限时中止解析。 */
it('stops if the source is disabled or permission is denied', async () => {
  vi.mocked(collect.getSource).mockResolvedValue({
    ...SOURCE,
    is_enabled: false,
  })
  await expect(resolveLivePoint(POINT.node_key)).rejects.toThrow('尚未启用')
  const archived = await resolveLivePoint(POINT.node_key, undefined, {
    requireEnabled: false,
  })
  expect(archived.node_key).toBe(POINT.node_key)
  vi.mocked(collect.getSource).mockRejectedValue(new Error('无采集权限'))
  await expect(resolveLivePoint(POINT.node_key)).rejects.toThrow('无采集权限')
})
/** 验证已中止的工具执行不会创建卡片或发起请求。 */
it('aborted tool execution cannot create a card or request data', async () => {
  const controller = new AbortController()
  controller.abort()
  await expect(
    runLiveTool(
      {
        call_id: '1',
        name: WATCH_POINT,
        arguments: { node_key: POINT.node_key },
      },
      controller.signal,
    ),
  ).rejects.toThrow()
  expect(collect.getSource).not.toHaveBeenCalled()
})
/** 验证点位检索返回语义候选与降级说明。 */
it('returns semantic candidates and the explicit degradation note', async () => {
  vi.mocked(search.searchCollectPoints).mockResolvedValue({
    items: [],
    mode: 'keyword',
    pending_count: 2,
    note: '未分配嵌入模型',
  })
  const raw = await runLiveTool({
    call_id: 's',
    name: SEARCH_POINTS,
    arguments: { query: '送风热不热', source_id: SOURCE_ID },
  })
  expect(JSON.parse(raw)).toMatchObject({
    mode: 'keyword',
    pending_count: 2,
    note: '未分配嵌入模型',
  })
  expect(search.searchCollectPoints).toHaveBeenCalledWith(
    '送风热不热',
    SOURCE_ID,
    undefined,
  )
})
/** 验证未指定数据源过滤时检索全部可用数据源。 */
it('searches every source when no source filter is requested', async () => {
  vi.mocked(search.searchCollectPoints).mockResolvedValue({
    items: [
      {
        id: POINT.id,
        node_key: POINT.node_key,
        code: POINT.code,
        name: POINT.name,
        description: POINT.description ?? null,
        unit: POINT.unit,
        source_id: SOURCE_ID,
        source_name: SOURCE.name,
        source_protocol: 'modbus_tcp',
        is_enabled: true,
        is_exact: false,
        score: 0.8,
      },
    ],
    mode: 'keyword',
    pending_count: 0,
  })
  const raw = await runLiveTool({
    call_id: 'all',
    name: SEARCH_POINTS,
    arguments: { query: '出口温度' },
  })
  expect(search.searchCollectPoints).toHaveBeenCalledWith(
    '出口温度',
    undefined,
    undefined,
  )
  expect(JSON.parse(raw)).toMatchObject({
    items: [{ source_id: SOURCE_ID, source_protocol: 'modbus_tcp' }],
  })
})
/** 验证关键词中拼接数据源 UUID 时在检索前被拒绝。 */
it('rejects a source UUID appended to keywords before searching', async () => {
  vi.mocked(search.searchCollectPoints).mockResolvedValue({
    items: [],
    mode: 'keyword',
    pending_count: 0,
  })
  await expect(
    runLiveTool({
      call_id: 'source-in-query',
      name: SEARCH_POINTS,
      arguments: {
        query: `demo.line.DB20.REAL100 ${SOURCE_ID}`,
        source_id: SOURCE_ID,
      },
    }),
  ).rejects.toThrow('source_id')
  expect(collect.getSource).not.toHaveBeenCalled()
  expect(search.searchCollectPoints).not.toHaveBeenCalled()
})
/** 验证完整 UUID 作为点位编码时被原样保留检索。 */
it('preserves a UUID used as the complete point code', async () => {
  vi.mocked(search.searchCollectPoints).mockResolvedValue({
    items: [],
    mode: 'keyword',
    pending_count: 0,
  })
  await runLiveTool({
    call_id: 'uuid-point-code',
    name: SEARCH_POINTS,
    arguments: { query: SOURCE_ID, source_id: SOURCE_ID },
  })
  expect(search.searchCollectPoints).toHaveBeenCalledWith(
    SOURCE_ID,
    SOURCE_ID,
    undefined,
  )
})
/** 验证来源与点位标识冲突的卡片回执被拒绝。 */
it('rejects a card receipt whose source contradicts its point identity', () => {
  expect(
    parseLivePoint(
      JSON.stringify({
        ...LIVE_POINT,
        source_id: '00000000-0000-4000-8000-000000000099',
      }),
    ),
  ).toBeNull()
})
/** 验证旧格式卡片回执可恢复并补全数据源标识。 */
it('restores older card receipts and refreshes source metadata before watching', () => {
  const legacy = JSON.stringify({
    kind: 'collect.live.v1',
    node_key: POINT.node_key,
    name: POINT.name,
    source_name: SOURCE.name,
    unit: POINT.unit,
  })
  expect(parseLivePoint(legacy)).toMatchObject({
    source_id: SOURCE_ID,
    source_protocol: null,
  })
})
/** 验证非法检索入参被拒绝且不发起检索请求。 */
it.each([
  { query: '' },
  { query: 'x'.repeat(301) },
  { query: '温度', source_id: '../x' },
])('validates search inputs', async (arguments_) => {
  await expect(
    runLiveTool({ call_id: 's', name: SEARCH_POINTS, arguments: arguments_ }),
  ).rejects.toThrow()
  expect(search.searchCollectPoints).not.toHaveBeenCalled()
})
/** 验证格式非法的卡片回执被拒绝恢复。 */
it.each([
  undefined,
  '{}',
  '[]',
  '{',
  JSON.stringify({ ...LIVE_POINT, unit: 12 }),
  JSON.stringify({ ...LIVE_POINT, node_key: '../x' }),
  JSON.stringify({ ...LIVE_POINT, node_key: `${SOURCE_ID}:with space` }),
  JSON.stringify({ ...LIVE_POINT, node_key: `${SOURCE_ID}:temperature:raw` }),
  JSON.stringify({ ...LIVE_POINT, node_key: `${SOURCE_ID}:temperature\u007f` }),
])('rejects malformed card receipts', (value) => {
  expect(parseLivePoint(value)).toBeNull()
})
/** 验证失败的工具步骤不会生成实时卡片。 */
it('failed steps do not become cards', () => {
  expect(
    livePointOfStep({
      kind: 'client_tool',
      name: WATCH_POINT,
      state: 'failed',
      title: '',
      error: 'failed',
      output: JSON.stringify(LIVE_POINT),
    }),
  ).toBeNull()
})

/** 验证相同工具步骤在流式重复渲染中复用已解析点位引用且仅执行一次 JSON.parse。 */
it('memoizes parsed live point per step reference and refreshes when output changes', () => {
  const step = {
    kind: 'client_tool' as const,
    name: WATCH_POINT,
    state: 'succeeded' as const,
    title: '',
    error: null,
    output: JSON.stringify(LIVE_POINT),
  }
  const parseSpy = vi.spyOn(JSON, 'parse')
  try {
    const first = livePointOfStep(step)
    const second = livePointOfStep(step)
    expect(first).toEqual(LIVE_POINT)
    expect(second).toBe(first)
    expect(parseSpy).toHaveBeenCalledTimes(1)

    step.output = JSON.stringify({ ...LIVE_POINT, name: '新点位名' })
    const updated = livePointOfStep(step)
    expect(updated?.name).toBe('新点位名')
    expect(updated).not.toBe(first)
    expect(parseSpy).toHaveBeenCalledTimes(2)
  } finally {
    parseSpy.mockRestore()
  }
})
/** 验证历史会话回放对实时卡片回执的筛选行为。 */
describe('history replay', () => {
  /** 验证仅匹配真实查看调用的回执会被恢复为卡片。 */
  it('restores only a receipt matched to an actual watch call', () => {
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'assistant',
          content_json: {
            text: '',
            tool_calls: [
              {
                id: 'call1',
                name: WATCH_POINT,
                args: { node_key: POINT.node_key },
              },
            ],
          },
          steps: [],
        },
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'call1',
            text: JSON.stringify(LIVE_POINT),
          },
          steps: [],
        },
        { role: 'assistant', content_json: { text: '卡片已打开' }, steps: [] },
      ],
    })
    expect(log.entries[0]?.step?.output).toBe(JSON.stringify(LIVE_POINT))
    expect(log.entries[1]?.text).toBe('卡片已打开')
  })
  /** 验证无匹配调用的任意工具输出不会被渲染为卡片。 */
  it('does not render arbitrary tool output as a live card', () => {
    const log = replayKnowledgeLog({
      messages: [
        {
          role: 'tool',
          content_json: {
            tool_call_id: 'unknown',
            text: JSON.stringify(LIVE_POINT),
          },
          steps: [],
        },
      ],
    })
    expect(log.entries).toEqual([])
  })
})

/** 验证清空会话后丢弃已取消回合的迟到工具回执。 */
it('clearing a session discards late tool receipts from the cancelled turn', async () => {
  let release: ((value: typeof SOURCE) => void) | undefined
  let entered: (() => void) | undefined
  const started = new Promise<void>((resolve) => {
    entered = resolve
  })
  vi.mocked(collect.getSource).mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve
        entered?.()
      }),
  )
  let log = emptyLog()
  const state: RunState = { running: null }
  /** 中止当前运行中的回合。 */
  const abort = () => {
    state.running?.abort()
    state.running = null
  }
  let round = 0
  const send = createKnowledgeSender({
    sessionId: () => 'session',
    state,
    failedQuestion: ref<ChatEntry | null>(null),
    isRunning: ref(false),
    abort,
    edit: (next) => {
      log = next(log)
    },
    advance: async function* () {
      await Promise.resolve()
      round += 1
      yield round === 1
        ? `event: client_tool.request\ndata: ${JSON.stringify({ calls: [{ call_id: 'w', name: WATCH_POINT, arguments: { node_key: POINT.node_key } }] })}\n\n`
        : 'event: turn.done\ndata: {"reply":"卡片已打开"}\n\n'
    },
  })
  const sending = send('查看温度')
  await started
  abort()
  log = emptyLog()
  release?.(SOURCE)
  await sending
  expect(log.entries).toEqual([])
})

/** 验证过长的点位描述被拒绝并提示使用关键词。 */
it.each([120, 1212])(
  'rejects a %i-character verbose point description with keyword guidance',
  async (length) => {
    vi.mocked(search.searchCollectPoints).mockResolvedValue({
      items: [],
      mode: 'hybrid',
      pending_count: 0,
      note: null,
    })
    const query = '动力换热2#阀门 实时开度 当前开度百分比位置反馈信号。'
      .repeat(50)
      .slice(0, length)
    await expect(
      runLiveTool({
        call_id: 'search',
        name: SEARCH_POINTS,
        arguments: { query },
      }),
    ).rejects.toThrow('关键词')
    expect(search.searchCollectPoints).not.toHaveBeenCalled()
  },
)

/** 验证简短关键词与标识符原样透传检索。 */
it.each(['动力换热 2#阀门 开度', 'x'.repeat(80)])(
  'preserves concise keywords and identifiers: %s',
  async (query) => {
    vi.mocked(search.searchCollectPoints).mockResolvedValue({
      items: [],
      mode: 'hybrid',
      pending_count: 0,
      note: null,
    })
    await runLiveTool({
      call_id: 'search',
      name: SEARCH_POINTS,
      arguments: { query },
    })
    expect(search.searchCollectPoints).toHaveBeenCalledWith(
      query,
      undefined,
      undefined,
    )
  },
)

/** 验证未提供数据源标识时检索全部有权限数据源。 */
it.each([null, ''])(
  'searches all permitted sources when the model has no source id: %s',
  async (sourceId) => {
    vi.mocked(search.searchCollectPoints).mockResolvedValue({
      items: [],
      mode: 'hybrid',
      pending_count: 0,
      note: null,
    })
    await runLiveTool({
      call_id: 'search',
      name: SEARCH_POINTS,
      arguments: { query: '余热回收 水箱 温度', source_id: sourceId },
    })
    expect(search.searchCollectPoints).toHaveBeenCalledWith(
      '余热回收 水箱 温度',
      undefined,
      undefined,
    )
  },
)

/** 验证拒绝虚构的全零 UUID 作为数据源标识。 */
it('rejects the invented nil UUID instead of reporting no matching points', async () => {
  vi.mocked(search.searchCollectPoints).mockResolvedValue({
    items: [],
    mode: 'hybrid',
    pending_count: 0,
    note: null,
  })
  await expect(
    runLiveTool({
      call_id: 'search',
      name: SEARCH_POINTS,
      arguments: {
        query: '余热回收 水箱 温度',
        source_id: '00000000-0000-0000-0000-000000000000',
      },
    }),
  ).rejects.toThrow('null')
  expect(search.searchCollectPoints).not.toHaveBeenCalled()
})

/** 验证数据源不存在时拒绝查询并提示省略数据源标识。 */
it('rejects a nonexistent source without returning a misleading empty match list', async () => {
  vi.mocked(collect.getSource).mockRejectedValue(
    new BizError(41101, '数据源不存在', 404, 'test'),
  )
  await expect(
    runLiveTool({
      call_id: 's',
      name: SEARCH_POINTS,
      arguments: { query: '余热回收 水箱 温度', source_id: SOURCE_ID },
    }),
  ).rejects.toThrow('省略source_id')
  expect(search.searchCollectPoints).not.toHaveBeenCalled()
})

/** 验证无权限数据源不会被静默放宽为全量检索。 */
it('does not broaden a forbidden source to all sources', async () => {
  vi.mocked(collect.getSource).mockRejectedValue(
    new BizError(40301, '无采集权限', 403, 'test'),
  )
  await expect(
    runLiveTool({
      call_id: 's',
      name: SEARCH_POINTS,
      arguments: { query: '余热回收 水箱 温度', source_id: SOURCE_ID },
    }),
  ).rejects.toThrow(/无采集权限.*kb\.list_bases/)
  expect(search.searchCollectPoints).not.toHaveBeenCalled()
})

/** 验证点位检索或解析失败时附带改查知识库的恢复指引。 */
it('guides the agent toward knowledge base fallback on collect failures', async () => {
  await expect(resolveLivePoint('node_key_123')).rejects.toThrow(
    /collect\.search_points.*kb\.list_bases/,
  )
  await expect(
    runLiveTool({
      call_id: 'w-bad',
      name: WATCH_POINT,
      arguments: { node_key: 123 },
    }),
  ).rejects.toThrow(/collect\.search_points.*kb\.list_bases/)
  vi.mocked(search.searchCollectPoints).mockRejectedValueOnce(
    new BizError(41102, '点位不存在', 404, 'test'),
  )
  await expect(
    runLiveTool({
      call_id: 's-404',
      name: SEARCH_POINTS,
      arguments: { query: '综合能耗' },
    }),
  ).rejects.toThrow(/不存在.*kb\.list_bases/)
  vi.mocked(search.searchCollectPoints).mockRejectedValueOnce(
    new BizError(40302, '缺少点位权限', 403, 'test'),
  )
  await expect(
    runLiveTool({
      call_id: 's-403',
      name: SEARCH_POINTS,
      arguments: { query: '综合能耗' },
    }),
  ).rejects.toThrow(/无采集权限.*kb\.list_bases/)
  vi.mocked(search.searchCollectPoints).mockRejectedValueOnce(
    new BizError(51104, '检索超时', 503, 'test'),
  )
  await expect(
    runLiveTool({
      call_id: 's-503',
      name: SEARCH_POINTS,
      arguments: { query: '综合能耗' },
    }),
  ).rejects.toThrow(/采集服务暂时不可用.*kb\.list_bases/)
})
