/** @fileoverview 助手输入区按键判定、开关快捷键与修饰键标签契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  composeKeyOf,
  isAssistantToggle,
  modLabelOf,
  type ComposeKeyStroke,
} from '@/features/ai/composeKeys'

/**
 * 构造按键事件测试样例。
 * @param part 待覆盖的按键属性
 */
function stroke(part: Partial<ComposeKeyStroke>): ComposeKeyStroke {
  return {
    key: '',
    shiftKey: false,
    altKey: false,
    metaKey: false,
    ctrlKey: false,
    isComposing: false,
    keyCode: 0,
    ...part,
  }
}

/** 输入区按键动作判定测试。 */
describe('composeKeyOf', () => {
  /** 验证单独 Enter 触发发送动作。 */
  it('Enter 发送', () => {
    expect(composeKeyOf(stroke({ key: 'Enter' }), true)).toBe('send')
  })

  /** 验证 Cmd/Ctrl+Enter 触发发送动作。 */
  it('⌘Enter / Ctrl+Enter 同样发送', () => {
    expect(composeKeyOf(stroke({ key: 'Enter', metaKey: true }), true)).toBe(
      'send',
    )
    expect(composeKeyOf(stroke({ key: 'Enter', ctrlKey: true }), true)).toBe(
      'send',
    )
  })

  /** 验证 Shift/Alt+Enter 不触发发送动作。 */
  it('Shift/Alt+Enter 是换行，交回给输入框', () => {
    expect(
      composeKeyOf(stroke({ key: 'Enter', shiftKey: true }), true),
    ).toBeNull()
    expect(
      composeKeyOf(stroke({ key: 'Enter', altKey: true }), true),
    ).toBeNull()
  })

  /** 验证输入法组合期间 Enter 不触发发送。 */
  it('IME 组合中的 Enter 不发送（isComposing 与 keyCode 229 两个口径）', () => {
    expect(
      composeKeyOf(stroke({ key: 'Enter', isComposing: true }), true),
    ).toBeNull()
    expect(
      composeKeyOf(stroke({ key: 'Enter', keyCode: 229 }), true),
    ).toBeNull()
  })

  /** 验证空草稿按上方向键召回历史，非空草稿忽略。 */
  it('草稿为空时 ↑ 召回，非空时让给光标移动', () => {
    expect(composeKeyOf(stroke({ key: 'ArrowUp' }), false)).toBe('recall')
    expect(composeKeyOf(stroke({ key: 'ArrowUp' }), true)).toBeNull()
  })

  /** 验证带修饰键的上方向键不触发召回。 */
  it('带修饰键的 ↑ 不召回', () => {
    expect(
      composeKeyOf(stroke({ key: 'ArrowUp', metaKey: true }), false),
    ).toBeNull()
  })
})

/** 助手面板切换快捷键判定测试。 */
describe('isAssistantToggle', () => {
  /** 验证 Cmd/Ctrl+I 不区分大小写均可触发切换。 */
  it('⌘I 与 Ctrl+I 都算，大小写不挑', () => {
    expect(isAssistantToggle(stroke({ key: 'i', metaKey: true }))).toBe(true)
    expect(isAssistantToggle(stroke({ key: 'I', ctrlKey: true }))).toBe(true)
  })

  /** 验证无修饰键或带 Shift 的组合不触发切换。 */
  it('裸 i 或带 Shift 的不算', () => {
    expect(isAssistantToggle(stroke({ key: 'i' }))).toBe(false)
    expect(
      isAssistantToggle(stroke({ key: 'i', metaKey: true, shiftKey: true })),
    ).toBe(false)
  })
})

/** 平台修饰键标签测试。 */
describe('modLabelOf', () => {
  /** 验证不同平台返回对应的修饰键符号或名称。 */
  it('Mac 系是 ⌘，其余是 Ctrl', () => {
    expect(modLabelOf('MacIntel')).toBe('⌘')
    expect(modLabelOf('iPhone')).toBe('⌘')
    expect(modLabelOf('Win32')).toBe('Ctrl')
    expect(modLabelOf('Linux x86_64')).toBe('Ctrl')
  })
})
