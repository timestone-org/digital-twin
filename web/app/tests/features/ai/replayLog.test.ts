/**
 * @fileoverview 库里的历史回放成时间线的规矩。
 *
 * 守的是几条容易静默漂掉的映射：循环代发的「（自动继续）」催促要回放成 note
 * 而不是用户的话（否则历史里像用户自己在念咒）；工具消息不回放（那是模型的
 * 输入）；步骤标题库里不存，回放时要用名字与状态凑出来。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type {
  AssistantMessage,
  AssistantSessionDetail,
  AssistantStep,
} from '@dt/contracts'

import { ASSISTANT_ASK_TOOL } from '@dt/contracts'

import { __resetEntryIds } from '@/features/ai/conversationLog'
import { AUTO_CONTINUE_PREFIX, replayedLog } from '@/features/ai/replayLog'
import {
  PLAN_CONTINUE_NOTE,
  PLAN_CONTINUE_TEXT,
} from '@/features/ai/turnRunner'
import AiToolCard from '@/components/ai/AiToolCard.vue'
import { outputPreview } from '@/features/ai/stepPreview'

function stepOf(partial: Partial<AssistantStep> = {}): AssistantStep {
  return {
    id: 'st1',
    message_id: 'm1',
    seq: 1,
    kind: 'server_tool',
    name: 'points.search',
    state: 'succeeded',
    input_json: null,
    output_json: null,
    error: null,
    started_at: null,
    ended_at: null,
    created_at: '',
    ...partial,
  }
}

function messageOf(partial: Partial<AssistantMessage> = {}): AssistantMessage {
  return {
    id: 'm1',
    session_id: 's1',
    seq: 1,
    role: 'user',
    content_json: { text: '帮我绑点' },
    usage_json: null,
    steps: [],
    created_at: '',
    ...partial,
  }
}

function detailOf(messages: AssistantMessage[]): AssistantSessionDetail {
  return {
    id: 's1',
    user_id: 'u1',
    title: '',
    surface_kind: 'dashboard-editor',
    surface_ref: null,
    is_archived: false,
    row_version: 1,
    last_error: null,
    model_profile: null,
    reasoning_effort: null,
    created_at: '',
    updated_at: '',
    messages,
    plan_json: null,
  }
}

beforeEach(() => {
  __resetEntryIds()
})

describe('各 role 的映射', () => {
  it('用户说的回放成 user，助手说的回放成 assistant', () => {
    const log = replayedLog(
      detailOf([
        messageOf({ seq: 1 }),
        messageOf({
          id: 'm2',
          seq: 2,
          role: 'assistant',
          content_json: { text: '好的' },
        }),
      ]),
    )
    expect(log.entries.map((one) => [one.role, one.text])).toEqual([
      ['user', '帮我绑点'],
      ['assistant', '好的'],
    ])
  })

  it('助手消息先摆步骤再摆正文', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: { text: '绑好了' },
          steps: [stepOf(), stepOf({ id: 'st2', seq: 2, name: 'points.bind' })],
        }),
      ]),
    )
    expect(log.entries.map((one) => one.role)).toEqual([
      'step',
      'step',
      'assistant',
    ])
  })

  it('助手正文为空时只回放步骤，不生出空气泡', () => {
    const log = replayedLog(
      detailOf([
        messageOf({ role: 'assistant', content_json: {}, steps: [stepOf()] }),
      ]),
    )
    expect(log.entries.map((one) => one.role)).toEqual(['step'])
  })

  it('工具消息不回放：工具结果是模型的输入，不是给人看的', () => {
    const log = replayedLog(
      detailOf([
        messageOf({ role: 'tool', content_json: { text: '{"ok":true}' } }),
      ]),
    )
    expect(log.entries).toEqual([])
  })
})

describe('自动继续的催促', () => {
  it('「（自动继续）」开头的用户消息回放成 note，不是用户的话', () => {
    const log = replayedLog(
      detailOf([messageOf({ content_json: { text: PLAN_CONTINUE_TEXT } })]),
    )
    expect(log.entries.map((one) => one.role)).toEqual(['note'])
  })

  it('回放出来的 note 与直播时那条同一句话', () => {
    const log = replayedLog(
      detailOf([messageOf({ content_json: { text: PLAN_CONTINUE_TEXT } })]),
    )
    expect(log.entries[0]?.text).toBe(PLAN_CONTINUE_NOTE)
  })

  it('识别的前缀确实是 turnRunner 催促用语的开头（漂开这条映射就失灵）', () => {
    expect(PLAN_CONTINUE_TEXT.startsWith(AUTO_CONTINUE_PREFIX)).toBe(true)
  })
})

describe('步骤标题', () => {
  it('库里不存标题，用名字与状态凑一句', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: {},
          steps: [
            stepOf(),
            stepOf({ id: 'st2', seq: 2, state: 'failed', error: '点位不存在' }),
            stepOf({ id: 'st3', seq: 3, state: 'awaiting_client' }),
          ],
        }),
      ]),
    )
    expect(log.entries.map((one) => one.text)).toEqual([
      'points.search 执行成功',
      'points.search 执行失败',
      'points.search 未完成',
    ])
    expect(log.entries[1]?.step?.error).toBe('点位不存在')
  })

  it('客户端工具的步骤与直播时同一套措辞', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: {},
          steps: [
            stepOf({ kind: 'client_tool', name: 'dashboard.save' }),
            stepOf({
              id: 'st2',
              seq: 2,
              kind: 'client_tool',
              name: 'dashboard.save',
              state: 'failed',
              error: 'x',
            }),
          ],
        }),
      ]),
    )
    expect(log.entries.map((one) => one.text)).toEqual([
      'dashboard.save 做完了',
      'dashboard.save 没做成',
    ])
  })

  it('模型那一步与直播同口径：后面跟了几个工具就说决定调用几个，没有就是给出答复', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: {},
          steps: [
            stepOf({ id: 'm1', kind: 'model', name: 'model' }),
            stepOf({ id: 't1', seq: 2 }),
            stepOf({ id: 't2', seq: 3 }),
            stepOf({ id: 'm2', seq: 4, kind: 'model', name: 'model' }),
          ],
        }),
      ]),
    )
    expect(log.entries.map((one) => one.text)).toEqual([
      '决定调用 2 个工具',
      'points.search 执行成功',
      'points.search 执行成功',
      '给出答复',
    ])
  })

  it('名字缺失时退回种类，不出现空标题', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: {},
          steps: [stepOf({ name: '', kind: 'server_tool' })],
        }),
      ]),
    )
    expect(log.entries[0]?.text).toBe('server_tool 执行成功')
  })
})

describe('坏形状防御', () => {
  it('content_json 里没有文本或不是字符串时整条跳过，不渲染 undefined', () => {
    const log = replayedLog(
      detailOf([
        messageOf({ content_json: {} }),
        messageOf({ id: 'm2', seq: 2, content_json: { text: 42 } }),
      ]),
    )
    expect(log.entries).toEqual([])
  })

  it('认不出的 role 一律不回放', () => {
    const log = replayedLog(
      detailOf([
        messageOf({ role: 'system', content_json: { text: '提示词' } }),
      ]),
    )
    expect(log.entries).toEqual([])
  })
})

describe('回放里的入参与产出', () => {
  it('历史完整结果先生成展示，内部回执指纹不进入可读详情', async () => {
    const raw = {
      items: Array.from({ length: 20 }, (_, at) => ({
        id: `point-${at + 1}`,
        name: `${at + 1}号循环泵温度`,
        description: '现场采集点位，用于查询当前设备状态与测量信息'.repeat(3),
      })),
      metadata: { has_more: true, next_page: 2 },
      warnings: ['只返回第一页'],
    }
    const stored = {
      body: JSON.stringify(raw),
      receipt_sha256: 'internal-receipt-fingerprint',
    }
    expect(stored.body.length).toBeGreaterThan(1_500)
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: { text: '好了' },
          steps: [stepOf({ output_json: stored })],
        }),
      ]),
    )
    const step = log.entries.find((one) => one.role === 'step')?.step
    if (step === undefined) throw new Error('缺少历史步骤')
    const wrapper = mount(AiToolCard, { props: { step } })
    expect(wrapper.text()).toContain('返回 20 条结果')
    await wrapper.get('.ai-step__head').trigger('click')
    expect(wrapper.find('table').exists()).toBe(true)
    expect(wrapper.text()).toContain('metadata.next_page: 2')
    expect(wrapper.text()).toContain('只返回第一页')
    expect(wrapper.text()).not.toContain('receipt_sha256')
    expect(wrapper.text()).not.toContain('internal-receipt-fingerprint')
    expect(step.output).toBe(outputPreview(stored))
  })

  it('历史紧凑正文按原文展示，不混入持久化指纹', () => {
    const text =
      'has_more: false\n\n| id | name |\n| --- | --- |\n| p1 | 温度 |'
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          steps: [
            stepOf({ output_json: { body: text, receipt_sha256: 'internal' } }),
          ],
        }),
      ]),
    )
    expect(
      log.entries.find((one) => one.role === 'step')?.step?.displayOutput,
    ).toBe(text)
  })

  it('库里存的那两格照样展得开', () => {
    // 不带回来的话，历史里的每一步都只剩一句标题，出错当场最该看的东西没了
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: { text: '好了' },
          steps: [
            stepOf({
              input_json: { q: '温度' },
              output_json: { body: '命中 3 条' },
            }),
          ],
        }),
      ]),
    )
    const step = log.entries.find((one) => one.role === 'step')?.step
    expect(step?.input).toEqual({ q: '温度' })
    expect(step?.output).toBe('命中 3 条')
  })

  it('回放里没有截图——它本来就不落库', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: { text: '看完了' },
          steps: [stepOf({ kind: 'client_tool', name: 'dashboard.capture' })],
        }),
      ]),
    )
    const step = log.entries.find((one) => one.role === 'step')?.step
    expect(step?.image).toBeUndefined()
  })
})

describe('回放不还原可点的提问卡片', () => {
  // ⚠ 那一轮早就结束了：点了也没有人在等这个答案。历史里它是一条普通工具步骤
  it('user.ask 回放成 step 而不是 ask', () => {
    const log = replayedLog(
      detailOf([
        messageOf({
          role: 'assistant',
          content_json: { text: '' },
          steps: [
            stepOf({
              kind: 'client_tool',
              name: ASSISTANT_ASK_TOOL,
              state: 'succeeded',
            }),
          ],
        }),
      ]),
    )
    expect(log.entries.map((one) => one.role)).toEqual(['step'])
    expect(log.entries.every((one) => one.ask === undefined)).toBe(true)
  })
})

describe('依据要跟着回放', () => {
  // ⚠ 不回放的表现是「问的时候看得见图，重开这条对话图就没了」：文档解析出来
  // 的那几张插图只挂在依据上，而依据此前只作为一帧流出去
  it('助手那条带着的引用回放成 citations，排在正文后面', () => {
    const log = replayedLog({
      messages: [
        {
          role: 'assistant',
          content_json: { text: '上限是 65 ℃。①' },
          steps: [],
          citations: [
            {
              marker: '①',
              chunk_id: 'c1',
              document_id: 'd1',
              document_title: '冷却水系统操作规程',
              base_name: '现场资料',
              heading_path: '二、运行参数',
              where: '第 2 页 · 二、运行参数',
              page: 2,
              page_end: null,
              text: '冷凝器出口温度不得高于 65 ℃',
              figures: [{ id: 'f1', caption: '图 1 冷却水回路', page: 2 }],
            },
          ],
        },
      ],
    })

    expect(log.entries.map((one) => one.role)).toEqual([
      'assistant',
      'citations',
    ])
    expect(log.entries[1]?.citations?.[0]?.figures).toHaveLength(1)
  })

  // ⚠ 空表不出这一条：一张空依据卡片会让用户以为出了什么问题
  it('没有引用的那一条不多出一个空块', () => {
    const log = replayedLog({
      messages: [
        {
          role: 'assistant',
          content_json: { text: '这份资料里没写' },
          steps: [],
          citations: [],
        },
      ],
    })

    expect(log.entries.map((one) => one.role)).toEqual(['assistant'])
  })
})

describe('客户端实际批次回执历史', () => {
  function batch(): AssistantMessage {
    return messageOf({
      role: 'assistant',
      content_json: {},
      steps: [
        stepOf({
          kind: 'client_tool',
          name: 'dashboard.save',
          state: 'awaiting_client',
          input_json: {
            calls: [
              {
                call_id: 'a',
                name: 'dashboard.save',
                arguments: { draft: true },
              },
              { call_id: 'b', name: 'dashboard.capture', arguments: {} },
              { call_id: 'c', name: 'user.ask', arguments: {} },
            ],
          },
        }),
      ],
    })
  }

  it('旧批次按call_id回放每项真实结果，无回执项保持未完成', () => {
    const log = replayedLog(
      detailOf([
        batch(),
        messageOf({
          role: 'tool',
          content_json: { tool_call_id: 'b', text: '[图片]' },
        }),
        messageOf({
          role: 'tool',
          content_json: { tool_call_id: 'c', text: '{"is_cancelled":true}' },
        }),
      ]),
    )
    expect(
      log.entries.map((entry) => [entry.step?.name, entry.step?.state]),
    ).toEqual([
      ['dashboard.save', 'awaiting_client'],
      ['dashboard.capture', 'succeeded'],
      ['user.ask', 'aborted'],
    ])
    expect(log.entries[0]?.step?.input).toEqual({ draft: 'true' })
    expect(log.entries[1]?.step?.output).toBe('[图片]')
  })

  it('未知回执不能结算已有动作，下一次用户发话之后的回执也不跨轮匹配', () => {
    const log = replayedLog(
      detailOf([
        batch(),
        messageOf({
          role: 'tool',
          content_json: { tool_call_id: 'fake', text: 'saved' },
        }),
        messageOf({ role: 'user', content_json: { text: '继续' } }),
        messageOf({
          role: 'tool',
          content_json: { tool_call_id: 'a', text: 'saved' },
        }),
      ]),
    )
    expect(log.entries.slice(0, 3).map((entry) => entry.step?.state)).toEqual([
      'awaiting_client',
      'awaiting_client',
      'awaiting_client',
    ])
  })

  it('旧失败回执与新持久化失败保留原因，不覆盖已结算状态', () => {
    const log = replayedLog(
      detailOf([
        batch(),
        messageOf({
          role: 'tool',
          content_json: { tool_call_id: 'a', text: '失败：保存冲突' },
        }),
        messageOf({
          role: 'assistant',
          content_json: {},
          steps: [
            stepOf({
              kind: 'client_tool',
              name: 'dashboard.save',
              state: 'failed',
              error: '版本冲突',
              input_json: { call_id: 'd', arguments: {} },
              output_json: { body: '失败：版本冲突' },
            }),
          ],
        }),
        messageOf({
          role: 'tool',
          content_json: { tool_call_id: 'd', text: 'saved' },
        }),
      ]),
    )
    expect(log.entries[0]?.step?.error).toBe('保存冲突')
    expect(log.entries[3]?.step?.error).toBe('版本冲突')
    expect(log.entries[3]?.step?.state).toBe('failed')
  })
})
