/**
 * @fileoverview 校验正文中的工具调用标签过滤行为，确保仅展示面向用户的文本。
 */
import { describe, expect, it } from 'vitest'

import { withoutToolCallBlocks } from '@/features/ai/toolCallText'

// 包含完整工具调用标签块的示例文本
const REAL = [
  '根据检索结果，内容太简略，需要看更多原文。',
  '',
  '<tool_call>',
  '<function=kb.read_chunk>',
  '<parameter=chunk_id>',
  '00000000-0000-4000-8000-000000000001',
  '</parameter>',
  '</function>',
  '</tool_call>',
].join('\n')

/** 测试文本中工具调用块的剔除规则。 */
describe('工具调用块不进显示', () => {
  /** 验证成对的工具调用块被整块剔除并保留正文。 */
  it('成对的那种整块摘掉，人话留着', () => {
    expect(withoutToolCallBlocks(REAL)).toBe(
      '根据检索结果，内容太简略，需要看更多原文。',
    )
  })

  /** 验证尚未闭合的工具调用块前缀也被剔除。 */
  it('还没闭合的那半截也摘掉', () => {
    const half = '先看看原文。\n\n<tool_call>\n<function=kb.re'

    expect(withoutToolCallBlocks(half)).toBe('先看看原文。')
  })

  /** 验证多个工具调用块逐一剔除并保留中间文本。 */
  it('一条里有好几块时逐块摘，中间的话留着', () => {
    const many = '甲<tool_call>a</tool_call>乙<tool_call>b</tool_call>丙'

    expect(withoutToolCallBlocks(many)).toBe('甲乙丙')
  })

  /** 验证不含工具调用块的文本保持原样且引用不变。 */
  it('没有块时原样返回，连引用都不换', () => {
    const plain = '上限是 65 ℃。①'

    expect(withoutToolCallBlocks(plain)).toBe(plain)
  })

  /** 验证仅包含工具调用块的文本过滤后为空字符串。 */
  it('整条都是块时剩下空串——那一条不该占一个气泡', () => {
    expect(withoutToolCallBlocks('<tool_call>x</tool_call>')).toBe('')
  })
})
