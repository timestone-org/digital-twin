/** @fileoverview 内建客户端工具注册、参数校验、提问桥调用与工作面隔离契约测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ASSISTANT_ASK_TOOL, type AssistantAskAnswer } from '@dt/contracts'

import { __resetAskHandler, setAskHandler } from '@/features/ai/askBridge'
import {
  askRequestOf,
  BUILTIN_CLIENT_TOOLS,
  isBuiltinTool,
  runBuiltinTool,
} from '@/features/ai/builtinTools'
import { __resetSurfaces } from '@/features/ai/surfaces'

// 测试用确认应答样例
const PICKED: AssistantAskAnswer = {
  picked: ['yes'],
  free_text: null,
  is_cancelled: false,
}

/**
 * 构造内建提问工具调用对象。
 * @param args 工具调用参数
 */
function call(args: Record<string, unknown>): {
  call_id: string
  name: string
  arguments: Record<string, unknown>
} {
  return { call_id: 'c1', name: ASSISTANT_ASK_TOOL, arguments: args }
}

// 测试用提问参数样例
const ASKING = {
  question: '要覆盖这 12 条绑定吗？',
  options: [
    { value: 'yes', label: '覆盖' },
    { value: 'no', label: '留着' },
  ],
}

afterEach(() => {
  __resetAskHandler()
  __resetSurfaces()
})

/** 内建工具注册与调度测试。 */
describe('内建工具表', () => {
  /** 验证提问工具包含在内建工具集合中。 */
  it('提问在表里', () => {
    expect([...BUILTIN_CLIENT_TOOLS]).toContain(ASSISTANT_ASK_TOOL)
    expect(isBuiltinTool(ASSISTANT_ASK_TOOL)).toBe(true)
  })

  /** 验证非内建工具名不会被识别。 */
  it('别的名字不归它管', () => {
    expect(isBuiltinTool('dashboard.write_binding')).toBe(false)
  })

  /** 验证无工作面登记时仍可执行内建工具。 */
  it('一个工作面都没登记时照样跑得起来', async () => {
    setAskHandler(() => Promise.resolve(PICKED))
    await expect(runBuiltinTool(call(ASKING))).resolves.toEqual(PICKED)
  })

  /** 验证未知工具名会抛出异常。 */
  it('不认识的名字照样抛，不静默成功', async () => {
    await expect(
      runBuiltinTool({ call_id: 'c1', name: 'nope', arguments: {} }),
    ).rejects.toThrow(/nope/)
  })
})

/** 提问工具入参校验与规范化测试。 */
describe('入参窄化', () => {
  /** 验证可选开关与提示语的默认值。 */
  it('两个开关缺省是关的，提示语没给就是 null', () => {
    expect(askRequestOf(ASKING)).toEqual({
      question: '要覆盖这 12 条绑定吗？',
      options: [
        { value: 'yes', label: '覆盖' },
        { value: 'no', label: '留着' },
      ],
      allow_multiple: false,
      allow_free_text: false,
      free_text_label: null,
    })
  })

  /** 验证选项提示信息会被保留。 */
  it('补充说明跟着那一项带过来', () => {
    const parsed = askRequestOf({
      ...ASKING,
      options: [{ value: 'yes', label: '覆盖', hint: '温度槽会被换掉' }],
    })
    expect(parsed.options[0]?.hint).toBe('温度槽会被换掉')
  })

  /** 验证残缺或非法选项会被过滤。 */
  it('残缺的选项丢掉，不留一颗空白按钮', () => {
    const parsed = askRequestOf({
      ...ASKING,
      options: [{ value: 'yes', label: '覆盖' }, { value: 'no' }, 'nope', null],
    })
    expect(parsed.options).toHaveLength(1)
  })

  /** 验证缺失或空选项列表会抛出异常。 */
  it('一个选项都没有时抛：那就是自由提问，正是要换掉的行为', () => {
    expect(() =>
      askRequestOf({ question: '你想怎么办？', options: [] }),
    ).toThrow(/选项/)
    expect(() => askRequestOf({ question: '你想怎么办？' })).toThrow(/选项/)
  })

  /** 验证缺少问题文本会抛出异常。 */
  it('没有问题也抛', () => {
    expect(() => askRequestOf({ options: ASKING.options })).toThrow(/问题/)
  })
})

/** 提问桥调用行为测试。 */
describe('提问桥', () => {
  /** 验证无处理器时返回已取消结果。 */
  it('没人接时回一条取消，不抛', async () => {
    const answer = await runBuiltinTool(call(ASKING))
    expect(answer).toEqual({
      picked: [],
      free_text: null,
      is_cancelled: true,
    })
  })

  /** 验证问题及参数原样传递给处理器。 */
  it('问题原样交给处理器', async () => {
    const handler = vi.fn(() => Promise.resolve(PICKED))
    setAskHandler(handler)
    await runBuiltinTool(
      call({ ...ASKING, allow_multiple: true, free_text_label: '写个名字' }),
    )
    expect(handler).toHaveBeenCalledWith(
      expect.objectContaining({
        question: '要覆盖这 12 条绑定吗？',
        allow_multiple: true,
        free_text_label: '写个名字',
      }),
    )
  })
})

/** 工作面不重复登记内建工具的静态检查测试。 */
describe('没有哪个工作面自己登记内建工具', () => {
  const SURFACES = import.meta.glob<string>(
    '../../../src/pages/**/aiSurface.ts',
    { query: '?raw', import: 'default', eager: true },
  )

  /** 验证静态扫描确实匹配到工作面定义文件。 */
  it('确实扫到了那几份工作面（扫不到就等于这条闸没跑）', () => {
    expect(Object.keys(SURFACES).length).toBeGreaterThan(0)
  })

  /** 验证各工作面定义文件未包含内建工具名称。 */
  it.each(Object.keys(SURFACES))('%s 的 tools 里没有内建工具', (path) => {
    for (const builtin of BUILTIN_CLIENT_TOOLS) {
      expect(SURFACES[path] ?? '').not.toContain(builtin)
    }
  })
})
