/** @fileoverview 对话时间线的流式追加、回合收尾、截图上限、提问与引用条目契约测试。 */
import { beforeEach, describe, expect, it } from 'vitest'
import type { AssistantAskRequest } from '@dt/contracts'

import {
  MAX_KEPT_IMAGES,
  __resetEntryIds,
  emptyLog,
  withAnswered,
  withAsk,
  withCitations,
  withDelta,
  withReply,
  SAID_NOTHING,
  withSaid,
  withStep,
  type ConversationLog,
} from '@/features/ai/conversationLog'
import type { RunnerStep } from '@/features/ai/turnRunner'

// 测试用执行步骤样例
const STEP: RunnerStep = {
  kind: 'server_tool',
  name: 'points.search',
  state: 'succeeded',
  title: '查了点位',
  error: null,
}

/**
 * 提取时间线条目的角色列表。
 * @param log 对话时间线状态
 */
function roles(log: ConversationLog): string[] {
  return log.entries.map((one) => one.role)
}

/**
 * 提取时间线条目的文本列表。
 * @param log 对话时间线状态
 */
function texts(log: ConversationLog): string[] {
  return log.entries.map((one) => one.text)
}

beforeEach(() => {
  __resetEntryIds()
})

/** 流式增量追加行为测试。 */
describe('流式', () => {
  /** 验证同类型增量片段合并到同一条目。 */
  it('同一路的小块接成一条', () => {
    let log = emptyLog()
    log = withDelta(log, 'text', '好的')
    log = withDelta(log, 'text', '，我来绑')

    expect(log.entries).toHaveLength(1)
    expect(texts(log)).toEqual(['好的，我来绑'])
  })

  /** 验证正文与推理片段分别成条。 */
  it('说的话与想的过程各成一条', () => {
    let log = emptyLog()
    log = withDelta(log, 'reasoning', '先查点位')
    log = withDelta(log, 'text', '好的')

    expect(roles(log)).toEqual(['reasoning', 'assistant'])
  })

  /** 验证追加中的条目带有流式状态标记。 */
  it('正在长的那一条带着标记', () => {
    const log = withDelta(emptyLog(), 'text', '好')

    expect(log.entries[0]?.isStreaming).toBe(true)
  })

  /** 验证插入步骤后新正文片段另起条目。 */
  it('插进来一步就断句，之后的话另起一条', () => {
    let log = emptyLog()
    log = withDelta(log, 'text', '我先查一下')
    log = withStep(log, STEP)
    log = withDelta(log, 'text', '查到了')

    expect(roles(log)).toEqual(['assistant', 'step', 'assistant'])
  })

  /** 验证空增量片段不创建空条目。 */
  it('空的小块不生出一条空气泡', () => {
    const log = withDelta(emptyLog(), 'text', '')

    expect(log.entries).toEqual([])
  })
})

/** 回合收尾行为测试。 */
describe('回合收尾', () => {
  /** 验证已有流式正文时不重复追加整段答复。 */
  it('流出来过就不再补一遍整段', () => {
    let log = emptyLog()
    log = withDelta(log, 'text', '绑好了')
    log = withReply(log, '绑好了')

    expect(texts(log)).toEqual(['绑好了'])
    expect(log.entries[0]?.isStreaming).toBe(false)
  })

  /** 验证流式正文后出现收尾步骤时仍不重复追加答复。 */
  it('正文与整段之间夹着「给出答复」那一步，照样不补第二遍', () => {
    let log = emptyLog()
    log = withDelta(log, 'text', '是的，那是一张表格截图。')
    log = withStep(log, {
      kind: 'model',
      name: 'model',
      state: 'succeeded',
      title: '给出答复',
      error: null,
    })
    log = withReply(log, '是的，那是一张表格截图。')

    expect(roles(log)).toEqual(['assistant', 'step'])
    expect(texts(log)).toEqual(['是的，那是一张表格截图。', '给出答复'])
  })

  /** 验证无流式正文时补入整段答复。 */
  it('一个字都没流出来时才补上整段', () => {
    const log = withReply(emptyLog(), '绑好了')

    expect(roles(log)).toEqual(['assistant'])
    expect(texts(log)).toEqual(['绑好了'])
  })

  /** 验证无任何答复内容时追加空回复提示条目。 */
  it('一个字都没说时留一句话，而不是一片空白', () => {
    const log = withReply(emptyLog(), '')

    expect(roles(log)).toEqual(['note'])
    expect(texts(log)).toEqual([SAID_NOTHING])
  })

  /** 验证已有流式正文时即使收尾文本为空也不追加空回复提示。 */
  it('流出来过就不会再补那句话——那一轮明明说了', () => {
    let log = emptyLog()
    log = withDelta(log, 'text', '上限 65 ℃')
    log = withReply(log, '')

    expect(roles(log)).toEqual(['assistant'])
  })

  /** 验证回合收尾同时结束推理条目的流式状态。 */
  it('收尾会把想的过程那一条也停住', () => {
    let log = emptyLog()
    log = withDelta(log, 'reasoning', '想想')
    log = withReply(log, '好了')

    expect(log.entries[0]?.isStreaming).toBe(false)
  })
})

/** 整条消息追加行为测试。 */
describe('整条', () => {
  /** 验证提示消息以 note 角色记录。 */
  it('「已停下」是一句提示而不是一条错', () => {
    const log = withSaid(emptyLog(), 'note', '已停下')

    expect(roles(log)).toEqual(['note'])
  })

  /** 验证追加用户消息前会关闭未完成的流式正文。 */
  it('用户说的话先把正在长的收口', () => {
    let log = emptyLog()
    log = withDelta(log, 'text', '正在说')
    log = withSaid(log, 'user', '停，改一下')

    expect(log.openText).toBeNull()
    expect(roles(log)).toEqual(['assistant', 'user'])
  })
})

/** 步骤截图保留数量上限测试。 */
describe('截图封顶', () => {
  const SHOT = 'data:image/png;base64,iVBORw0KGgo='

  /**
   * 生成包含指定数量截图步骤的时间线。
   * @param count 截图步骤数量
   */
  function withShots(count: number): ConversationLog {
    let log = emptyLog()
    for (let at = 0; at < count; at += 1) {
      log = withStep(log, { ...STEP, name: `capture-${at}`, image: SHOT })
    }
    return log
  }

  /** 验证未超出上限时保留全部截图。 */
  it('没到上限时一张都不丢', () => {
    const log = withShots(MAX_KEPT_IMAGES)
    const kept = log.entries.filter((one) => one.step?.image !== undefined)
    expect(kept).toHaveLength(MAX_KEPT_IMAGES)
  })

  /** 验证超出上限时丢弃最早的截图。 */
  it('超出上限时丢的是最早的那几张', () => {
    const log = withShots(MAX_KEPT_IMAGES + 2)
    const withImage = log.entries.filter((one) => one.step?.image !== undefined)
    expect(withImage).toHaveLength(MAX_KEPT_IMAGES)
    expect(withImage[0]?.step?.name).toBe('capture-2')
  })

  /** 验证被丢弃的截图条目保留已丢弃标记。 */
  it('丢掉的那几张留一个记号，不是当作从来没有过', () => {
    const log = withShots(MAX_KEPT_IMAGES + 1)
    const first = log.entries[0]
    expect(first?.step?.image).toBeUndefined()
    expect(first?.step?.isImageDropped).toBe(true)
  })
})

// 测试用提问请求样例
const ASK: AssistantAskRequest = {
  question: '这一格的值从哪来？',
  options: [{ value: 'opcua', label: '实时点位' }],
  allow_multiple: false,
  allow_free_text: false,
  free_text_label: null,
}

/** 提问条目创建与应答行为测试。 */
describe('提问条目', () => {
  /** 验证新提问条目以问题为正文且初始无答案。 */
  it('摆出来时还没有答案，问题就是这一条的正文', () => {
    const log = withAsk(emptyLog(), 'a1', ASK)
    const entry = log.entries[0]
    expect(entry?.role).toBe('ask')
    expect(entry?.id).toBe('a1')
    expect(entry?.text).toBe('这一格的值从哪来？')
    expect(entry?.ask?.answer).toBeNull()
  })

  /** 验证插入提问条目会中断当前流式正文。 */
  it('提问也断句：它之后模型说的话是新的一段', () => {
    const streaming = withDelta(emptyLog(), 'text', '我看了看')
    const log = withAsk(streaming, 'a1', ASK)
    expect(log.openText).toBeNull()
    expect(log.entries[0]?.isStreaming).toBe(false)
  })

  /** 验证应答结果写回对应提问条目。 */
  it('答案落回那一条上', () => {
    const log = withAnswered(withAsk(emptyLog(), 'a1', ASK), 'a1', {
      picked: ['opcua'],
      free_text: null,
      is_cancelled: false,
    })
    expect(log.entries[0]?.ask?.answer?.picked).toEqual(['opcua'])
  })

  /** 验证已应答的提问不会被后续应答覆盖。 */
  it('答过的不许再改：结掉与点击同时到时只收得下第一条', () => {
    const once = withAnswered(withAsk(emptyLog(), 'a1', ASK), 'a1', {
      picked: ['opcua'],
      free_text: null,
      is_cancelled: false,
    })
    const twice = withAnswered(once, 'a1', {
      picked: [],
      free_text: null,
      is_cancelled: true,
    })
    expect(twice.entries[0]?.ask?.answer?.is_cancelled).toBe(false)
  })

  /** 验证未知提问编号保持时间线不变。 */
  it('认不出的 id 原样返回，不误伤别的条目', () => {
    const log = withAnswered(withAsk(emptyLog(), 'a1', ASK), 'a9', {
      picked: [],
      free_text: null,
      is_cancelled: true,
    })
    expect(log.entries[0]?.ask?.answer).toBeNull()
  })
})

/** 引用条目追加行为测试。 */
describe('引用那一条', () => {
  const CITED = {
    marker: '①',
    chunk_id: 'c1',
    document_id: 'd1',
    document_title: '冷却水操作规程.pdf',
    base_name: '手册库',
    heading_path: '二、运行参数',
    where: '第 3 页',
    page: 3,
    page_end: null,
    text: '出口温度不得高于 65 ℃',
    figures: [],
  }

  /** 验证引用列表作为独立末尾条目添加且正文为空。 */
  it('添在时间线末尾，自成一条', () => {
    const log = withCitations(withReply(emptyLog(), '上限 65 ℃ ①'), [CITED])
    expect(log.entries).toHaveLength(2)
    const last = log.entries[1]
    expect(last?.role).toBe('citations')
    expect(last?.citations).toEqual([CITED])
    expect(last?.text).toBe('')
  })

  /** 验证空引用列表不会修改时间线。 */
  it('一条引用都没有时原样返回', () => {
    const before = withReply(emptyLog(), '上限 65 ℃')
    expect(withCitations(before, [])).toBe(before)
  })
})
