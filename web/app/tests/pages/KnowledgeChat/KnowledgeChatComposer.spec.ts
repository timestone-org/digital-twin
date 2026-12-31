/**
 * @fileoverview 知识库对话输入区语音输入与草稿交互测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref, type Ref } from 'vue'

import KnowledgeChatComposer from '@/pages/KnowledgeChat/components/KnowledgeChatComposer.vue'
import type { SpeechStatus } from '@/features/speech/useSpeechInput'

const fake = vi.hoisted(() => ({
  start: vi.fn(),
  stop: vi.fn(),
  cancel: vi.fn(),
}))

let status: Ref<SpeechStatus>
let transcript: Ref<string>
let error: Ref<string>

vi.mock('@/features/speech/useSpeechInput', () => ({
  useSpeechInput: () => ({ status, transcript, error, ...fake }),
}))

beforeEach(() => {
  status = ref<SpeechStatus>('idle')
  transcript = ref('')
  error = ref('')
  fake.start.mockReset()
  fake.stop.mockReset()
  fake.cancel.mockReset()
})

enableAutoUnmount(afterEach)

afterEach(() => {
  document.body.innerHTML = ''
})

/**
 * 挂载对话输入区组件。
 * @param props 可选覆盖属性
 */
function render(
  props: Partial<{
    running: boolean
    asking: boolean
    speechEnabled: boolean
  }> = {},
): VueWrapper {
  return mount(KnowledgeChatComposer, {
    props: {
      running: false,
      asking: false,
      speechEnabled: true,
      bases: [],
      scope: null,
      ...props,
    },
    attachTo: document.body,
  })
}

/**
 * 查找语音输入按钮。
 * @param wrapper 组件包装器
 */
const mic = (wrapper: VueWrapper) =>
  wrapper.find(
    'button[aria-label="开始语音输入"], button[aria-label="结束语音输入"]',
  )

/** 麦克风按钮显隐与状态相关测试。 */
describe('麦克风键', () => {
  /** 验证未启用语音输入时不显示麦克风按钮。 */
  it('没接语音识别就没有这枚键', () => {
    const wrapper = render({ speechEnabled: false })

    expect(mic(wrapper).exists()).toBe(false)
  })

  /** 验证启用语音输入时展示开始按钮及初始无障碍状态。 */
  it('接了就有，读屏名说清是开始', () => {
    const wrapper = render()

    expect(mic(wrapper).attributes('aria-label')).toBe('开始语音输入')
    expect(mic(wrapper).attributes('aria-pressed')).toBe('false')
  })

  /** 验证点击按钮可切换录音起停并同步按钮状态与提示文案。 */
  it('点一下开始录，录着时是按下态、读屏名变成结束、旁边说正在听', async () => {
    const wrapper = render()

    await mic(wrapper).trigger('click')
    expect(fake.start).toHaveBeenCalledTimes(1)

    status.value = 'listening'
    await nextTick()
    expect(mic(wrapper).attributes('aria-label')).toBe('结束语音输入')
    expect(mic(wrapper).attributes('aria-pressed')).toBe('true')
    expect(wrapper.text()).toContain('正在听')

    await mic(wrapper).trigger('click')
    expect(fake.stop).toHaveBeenCalledTimes(1)
  })

  /** 验证转写整理期间禁用按钮并显示整理中提示。 */
  it('整理中时键禁着、旁边说整理中', async () => {
    const wrapper = render()
    status.value = 'finishing'
    await nextTick()

    expect(mic(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('整理中')
  })

  /** 验证等待卡片反问回答期间同时禁用语音按钮与输入框。 */
  it('正等用户在卡片上回答时麦克风与文本框一起禁', () => {
    const wrapper = render({ asking: true })

    expect(mic(wrapper).attributes('disabled')).toBeDefined()
    expect(wrapper.find('textarea').attributes('disabled')).toBeDefined()
  })
})

/** 语音转写合并至草稿相关测试。 */
describe('转写进草稿', () => {
  /** 验证转写结果追加在起始草稿后并按最新内容整体覆盖。 */
  it('接在开始录音那一刻的草稿后面，中间补一个空格，每帧整体覆盖', async () => {
    const wrapper = render()
    await wrapper.find('textarea').setValue('前面')
    await mic(wrapper).trigger('click')
    status.value = 'listening'

    transcript.value = '冷却水'
    await nextTick()
    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe(
      '前面 冷却水',
    )

    transcript.value = '冷却水出口温度'
    await nextTick()
    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe(
      '前面 冷却水出口温度',
    )
  })

  /** 验证草稿为空或以换行结尾时不再额外补空格。 */
  it('草稿以换行结尾时不再补空格；草稿为空时也不补', async () => {
    const wrapper = render()
    await wrapper.find('textarea').setValue('前面\n')
    await mic(wrapper).trigger('click')
    transcript.value = '冷却水'
    await nextTick()
    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe(
      '前面\n冷却水',
    )

    status.value = 'idle'
    await wrapper.find('textarea').setValue('')
    await mic(wrapper).trigger('click')
    transcript.value = '润滑'
    await nextTick()
    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe(
      '润滑',
    )
  })

  /** 验证取消语音输入后清空转写并保留原草稿内容。 */
  it('作废后转写清空，草稿回到开始录音那一刻', async () => {
    const wrapper = render()
    await wrapper.find('textarea').setValue('前面')
    await mic(wrapper).trigger('click')
    status.value = 'listening'
    transcript.value = '冷却水'
    await nextTick()

    transcript.value = ''
    status.value = 'idle'
    await nextTick()

    expect(wrapper.find<HTMLTextAreaElement>('textarea').element.value).toBe(
      '前面 ',
    )
  })

  /** 验证整理完成后输入焦点返回文本框。 */
  it('整理完了焦点回到文本框', async () => {
    const wrapper = render()
    status.value = 'finishing'
    await nextTick()

    status.value = 'idle'
    await nextTick()

    expect(document.activeElement).toBe(wrapper.find('textarea').element)
  })
})

/** 语音输入期间的键盘操作相关测试。 */
describe('键盘', () => {
  /** 验证仅在录音中按 Escape 才触发取消操作。 */
  it('录音中按 Esc 等于作废；没在录时 Esc 放行', async () => {
    const wrapper = render()
    await wrapper.find('textarea').trigger('keydown', { key: 'Escape' })
    expect(fake.cancel).not.toHaveBeenCalled()

    status.value = 'listening'
    await nextTick()
    await wrapper.find('textarea').trigger('keydown', { key: 'Escape' })

    expect(fake.cancel).toHaveBeenCalledTimes(1)
  })

  /** 验证录音过程中按 Enter 不会发送消息。 */
  it('录音时 Enter 不发送未完成的转写', async () => {
    const wrapper = render()
    status.value = 'listening'
    await wrapper.find('textarea').setValue('上限多少')

    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('send')).toBeUndefined()
  })
})

/** 语音错误提示相关测试。 */
describe('出错', () => {
  /** 验证存在错误时以 alert 区域展示错误文案。 */
  it('错误摆在输入框上方，读屏按 alert 打断', async () => {
    const wrapper = render()
    error.value = '这套部署的语音识别此刻不可用'
    await nextTick()

    const notice = wrapper.find('[role="alert"]')

    expect(notice.exists()).toBe(true)
    expect(notice.text()).toContain('这套部署的语音识别此刻不可用')
  })

  /** 验证无错误时不渲染错误提示区域。 */
  it('没出错时没有那条提示', () => {
    const wrapper = render()

    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
  })
})

/** 验证回答生成期间禁用语音输入按钮。 */
it('回答期间不能开始录音', () => {
  const wrapper = render({ running: true })
  expect(mic(wrapper).attributes('disabled')).toBeDefined()
})

/** 验证连接与录音期间输入框只读且支持点击取消终止输入。 */
it('连接与录音期间草稿只读，取消按钮可终止本次输入', async () => {
  const wrapper = render()
  status.value = 'connecting'
  await nextTick()
  expect(wrapper.text()).toContain('连接中')
  expect(wrapper.find('textarea').attributes('readonly')).toBeDefined()
  await wrapper.find('button[aria-label="取消语音输入"]').trigger('click')
  expect(fake.cancel).toHaveBeenCalledTimes(1)
})
