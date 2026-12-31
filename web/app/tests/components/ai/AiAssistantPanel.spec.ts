/**
 * @fileoverview 助手面板组件测试：验证草稿提示、消息发送、快捷键、开场引导、附件处理、模型确认与用户提问交互。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { DtFilePicker, useConfirm } from '@dt/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, type EffectScope } from 'vue'

import { parseAttachment } from '@/api/assistant'
import AiAssistantPanel from '@/components/ai/AiAssistantPanel.vue'
import AiModelPicker from '@/components/ai/AiModelPicker.vue'
import { useAiConversation } from '@/composables/useAiConversation'
import { newComposeState } from '@/composables/useAiPanel'
import { __resetAskHandler, askUser } from '@/features/ai/askBridge'
import { __resetAiPorts, setAiPorts } from '@/features/ai/ports'

vi.mock('@/api/assistant', () => ({
  parseAttachment: vi.fn((filename: string) => {
    if (filename.endsWith('.txt'))
      return Promise.resolve({
        is_truncated: false,
        text: '上午一切正常\n下午停机',
        summary: '2 行',
      })
    if (!filename.endsWith('.csv'))
      return Promise.reject(new Error('只认得表格或纯文本'))
    return Promise.resolve({
      is_truncated: false,
      text: 'code | name\na | 温度',
      summary: '2 列 × 1 行',
    })
  }),
}))

/**
 * 通过文件选择器触发选择文件事件。
 * @param wrapper 已挂载的助手面板包装器
 * @param file 待选择的文件
 */
function pick(wrapper: ReturnType<typeof mountPanel>, file: File): void {
  wrapper.findComponent(DtFilePicker).vm.$emit('select', [file])
}

let scope: EffectScope | null = null

/**
 * 在独立作用域内创建对话并挂载助手面板。
 * @param sessionId 会话标识
 * @param starters 可选的空态开场引导文案列表
 */
function mountPanel(sessionId: string | null = 's1', starters?: string[]) {
  scope = effectScope()
  const chat = scope.run(() =>
    useAiConversation(
      () => sessionId,
      () => ({ kind: 'dashboard-editor', label: '大屏编辑器' }),
    ),
  )
  if (chat === undefined) throw new Error('对话没造出来')
  const compose = newComposeState()
  const wrapper = mount(AiAssistantPanel, {
    props: {
      chat,
      compose,
      surfaceLabel: '大屏编辑器',
      hint: '助手改的是草稿，保存要你自己按。',
      ...(starters === undefined ? {} : { starters }),
    },
  })
  return Object.assign(wrapper, { compose, chat })
}

afterEach(() => {
  useConfirm().resolve(false)
  scope?.stop()
  scope = null
  __resetAiPorts()
  __resetAskHandler()
})

// 测试用默认提问数据
const ASK = {
  question: '这一格的值从哪来？',
  options: [
    { value: 'opcua', label: '实时点位' },
    { value: 'dataset', label: '台账列' },
  ],
  allow_multiple: false,
  allow_free_text: false,
  free_text_label: null,
}

/** 验证助手面板基础交互、提示信息与模型状态控制。 */
describe('助手面板', () => {
  /** 验证模型未确认时保留草稿并禁止发送，且不影响重新核验与停止。 */
  it('模型未确认时保留草稿并暂停发送，重新核验入口可恢复且不影响停止', async () => {
    const wrapper = mountPanel()
    await wrapper.setProps({
      modelSelection: { isPicking: false, isUnconfirmed: true },
    })
    await wrapper.get('textarea').setValue('确认后再发送')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.chat.entries.value).toHaveLength(0)
    expect(wrapper.compose.draft.value).toBe('确认后再发送')
    expect(wrapper.text()).toContain('当前模型尚未确认')
    const retry = wrapper
      .findAll('button')
      .find((button) => button.text() === '重新核验模型')
    if (retry === undefined) throw new Error('缺少模型核验恢复入口')
    await retry.trigger('click')
    expect(wrapper.emitted('verify-model')).toHaveLength(1)
    await wrapper.setProps({
      modelSelection: { isPicking: true, isUnconfirmed: true },
    })
    expect(retry.attributes('disabled')).toBeDefined()
    wrapper.chat.isRunning.value = true
    await wrapper.vm.$nextTick()
    expect(wrapper.find('[aria-label="停止本轮对话"]').exists()).toBe(true)
    await wrapper.find('[aria-label="停止本轮对话"]').trigger('click')
    expect(wrapper.chat.isRunning.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证切换模型期间保留草稿且禁用模型选择，结束后恢复可选。 */
  it('切换模型时禁止发送并保留草稿，运行和切换期间都不接受模型选择', async () => {
    const wrapper = mountPanel()
    const models = ['default', 'codex'].map((id) => ({
      id,
      label: id,
      is_ready: true,
      has_vision: false,
      models: [],
      efforts: [],
    }))
    await wrapper.setProps({
      models,
      choice: { profile: 'default', effort: '' },
      modelSelection: { isPicking: true, isUnconfirmed: false },
    })
    await wrapper.get('textarea').setValue('稍后发送这份草稿')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.compose.draft.value).toBe('稍后发送这份草稿')
    expect(wrapper.chat.entries.value).toHaveLength(0)
    expect(wrapper.text()).toContain('正在确认模型')
    const picker = wrapper.getComponent(AiModelPicker)
    expect(picker.props('disabled')).toBe(true)
    picker.vm.$emit('pick', { profile: 'codex', effort: '' })
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('pick')).toBeUndefined()
    await wrapper.setProps({
      modelSelection: { isPicking: false, isUnconfirmed: false },
    })
    wrapper.chat.isRunning.value = true
    await wrapper.vm.$nextTick()
    expect(picker.props('disabled')).toBe(true)
    picker.vm.$emit('pick', { profile: 'codex', effort: '' })
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('pick')).toBeUndefined()
    wrapper.chat.isRunning.value = false
    await wrapper.vm.$nextTick()
    picker.vm.$emit('pick', { profile: 'codex', effort: '' })
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('pick')).toEqual([
      [{ profile: 'codex', effort: '' }],
    ])
    wrapper.unmount()
  })

  /** 验证无对话记录时展示空态引导文案。 */
  it('没说过话时给一句引导，而不是一片空白', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('请输入问题或操作需求')
  })

  /** 验证面板常驻展示需手动保存的提示文案。 */
  it('一直摆着「保存要你自己按」', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('保存要你自己按')
  })

  /** 验证面板展示当前所属页面名称。 */
  it('摆出当前在哪一页', () => {
    const wrapper = mountPanel()
    expect(wrapper.text()).toContain('大屏编辑器')
  })

  /** 验证上下文用量更新同步展示在进度条中。 */
  it('将流里的上下文预算接到输入区上方的进度条', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield `event: context\ndata: ${JSON.stringify({
          used_tokens: 8192,
          max_tokens: 32768,
          percent: 25,
          is_estimated: false,
          state: 'compressed',
          compression_count: 1,
        })}\n\n`
        yield 'event: turn.done\ndata: {"reply":"完成"}\n\n'
      },
    })
    const wrapper = mountPanel()
    await wrapper.chat.send('继续')
    await vi.waitFor(() => expect(wrapper.text()).toContain('上下文 25%'))
    expect(
      wrapper.get('[aria-label="上下文使用率"]').attributes('aria-valuenow'),
    ).toBe('25')
    expect(wrapper.text()).toContain('已自动压缩 1 次')
  })

  /** 验证点击收起按钮触发关闭事件。 */
  it('收起按钮往外报一声', async () => {
    const wrapper = mountPanel()
    await wrapper.find('button[aria-label="收起助手面板"]').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  /** 验证未启用助手服务时发送消息给出不可用提示。 */
  it('没装口子时发消息如实说不可用', async () => {
    const wrapper = mountPanel()
    await wrapper.find('textarea').setValue('帮我绑点')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('当前部署未启用助手服务')
    })
  })

  /** 验证发送的消息立即出现在对话流中。 */
  it('发出去的话立刻出现在流里', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield ''
      },
    })
    const wrapper = mountPanel()
    await wrapper.find('textarea').setValue('帮我绑点')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('帮我绑点')
    })
  })

  /** 验证点击清空对话前先弹出危险二次确认，取消保留记录，确认后清空。 */
  it('点击清空对话先弹危险二次确认，取消保留对话，确认后清空', async () => {
    const wrapper = mountPanel()
    wrapper.chat.note('历史消息')
    await flushPromises()

    const clearBtn = wrapper.get('button[aria-label="清空当前对话内容"]')
    await clearBtn.trigger('click')
    await flushPromises()

    expect(useConfirm().pending.value).toMatchObject({
      danger: true,
      title: '清空当前对话',
      confirmText: '清空',
    })
    expect(wrapper.chat.entries.value).toHaveLength(1)

    useConfirm().resolve(false)
    await flushPromises()
    expect(wrapper.chat.entries.value).toHaveLength(1)

    await clearBtn.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(wrapper.chat.entries.value).toHaveLength(0)
    wrapper.unmount()
  })
})

/** 验证聊天输入区快捷键行为。 */
describe('聊天快捷键', () => {
  /** 验证按 Enter 键直接发送消息。 */
  it('Enter 直接发送', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield ''
      },
    })
    const wrapper = mountPanel()
    await wrapper.find('textarea').setValue('帮我绑点')
    await wrapper.find('textarea').trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('帮我绑点')
    })
  })

  /** 验证输入法组合态下按 Enter 不触发发送。 */
  it('IME 组合中的 Enter 是在选字，不发送', async () => {
    const wrapper = mountPanel()
    await wrapper.find('textarea').setValue('wen du')
    await wrapper
      .find('textarea')
      .trigger('keydown', { key: 'Enter', isComposing: true })
    expect(
      (wrapper.find('textarea').element as HTMLTextAreaElement).value,
    ).toBe('wen du')
  })

  /** 验证草稿为空时按上方向键召回上一条用户消息。 */
  it('草稿为空时 ↑ 召回上一句自己说的话', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield ''
      },
    })
    const wrapper = mountPanel()
    await wrapper.find('textarea').setValue('把温度绑上去')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('把温度绑上去')
    })
    await wrapper.find('textarea').trigger('keydown', { key: 'ArrowUp' })
    expect(
      (wrapper.find('textarea').element as HTMLTextAreaElement).value,
    ).toBe('把温度绑上去')
  })

  /** 验证空闲时按 Esc 键收起面板。 */
  it('Esc 在闲着时收起面板', async () => {
    const wrapper = mountPanel()
    await wrapper.find('aside').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('close')).toHaveLength(1)
  })
})

/** 验证空态开场引导按钮行为。 */
describe('空态开场', () => {
  /** 验证点击开场引导文案仅填入草稿而不直接发送。 */
  it('点一句开场是填进草稿，不是直接发出去', async () => {
    const wrapper = mountPanel('s1', ['把温度绑到数值卡上'])
    const starter = wrapper
      .findAll('button')
      .find((one) => one.text() === '把温度绑到数值卡上')
    await starter?.trigger('click')
    expect(
      (wrapper.find('textarea').element as HTMLTextAreaElement).value,
    ).toBe('把温度绑到数值卡上')
    expect(wrapper.text()).toContain('请输入问题或操作需求')
  })
})

/** 验证附件上传、预览、发送合并与移除行为。 */
describe('附文件', () => {
  /** 验证表格附件加入待发区并支持展开查看全文。 */
  it('读出来的表挂成待发附件，点开能核对全文', async () => {
    const wrapper = mountPanel()
    pick(wrapper, new File(['code,name\na,温度\n'], '点表.csv'))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('点表.csv')
    })
    expect(wrapper.text()).toContain('2 列 × 1 行')
    const head = wrapper.find('.ai-file__head')
    await head.trigger('click')
    expect(wrapper.text()).toContain('code | name')
  })

  /** 验证支持挂载纯文本附件并展示摘要。 */
  it('纯文本文件同样收，不再只认点表', async () => {
    const wrapper = mountPanel()
    pick(wrapper, new File(['上午一切正常'], '巡检.txt'))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('巡检.txt')
    })
    expect(wrapper.text()).toContain('2 行')
  })

  /** 验证图片附件直接挂载并标注可见范围。 */
  it('贴图不走解析端点——它几兆字节，上去再原样下来纯属浪费', async () => {
    vi.mocked(parseAttachment).mockClear()
    const wrapper = mountPanel()
    pick(wrapper, new File(['x'], '现场.png', { type: 'image/png' }))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('现场.png')
    })
    expect(vi.mocked(parseAttachment)).not.toHaveBeenCalled()
    expect(wrapper.text()).toContain('图片 · 仅本轮对话可见')
  })

  /** 验证展开图片附件时渲染缩略图预览。 */
  it('图点开是缩略图，不是几兆字节的 data URI 摊在 pre 里', async () => {
    const wrapper = mountPanel()
    pick(wrapper, new File(['x'], '现场.png', { type: 'image/png' }))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('现场.png')
    })
    await wrapper.find('.ai-file__head').trigger('click')
    expect(wrapper.find('img.ai-file__thumb').exists()).toBe(true)
  })

  /** 验证发送消息时将附件合并进消息并清空待发区。 */
  it('发送时附件并进那句话，随后清空待发区', async () => {
    setAiPorts({
      advance: async function* () {
        await Promise.resolve()
        yield ''
      },
    })
    const wrapper = mountPanel()
    pick(wrapper, new File(['code,name\na,温度\n'], '点表.csv'))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('点表.csv')
    })
    await wrapper.find('textarea').setValue('照这张表绑')
    await wrapper.find('form').trigger('submit')
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('照这张表绑')
    })
    expect(wrapper.text()).toContain('参考文件 点表.csv')
    expect(wrapper.text()).toContain('code | name')
    expect(wrapper.find('.ai-file__head').exists()).toBe(false)
  })

  /** 验证支持移除待发附件。 */
  it('待发附件能移除', async () => {
    const wrapper = mountPanel()
    pick(wrapper, new File(['code\na\n'], '点表.csv'))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('点表.csv')
    })
    await wrapper
      .find('button[aria-label="移除附件 点表.csv"]')
      .trigger('click')
    expect(wrapper.find('.ai-file__head').exists()).toBe(false)
  })

  /** 验证不支持的文件类型会展示解析错误提示。 */
  it('读不了的文件如实报错，不静默吞掉', async () => {
    const wrapper = mountPanel()
    pick(wrapper, new File(['%PDF'], '手册.pdf'))
    await vi.waitFor(() => {
      expect(wrapper.text()).toContain('只认得')
    })
  })
})

/** 验证助手向用户发起选择提问的交互与生命周期。 */
describe('助手问用户拿主意', () => {
  /** 验证提问卡片渲染问题文本与全部选项。 */
  it('提问摆成一张可点的卡片，问题与选项都在上面', async () => {
    const wrapper = mountPanel()
    void askUser(ASK)
    await vi.waitFor(() => {
      expect(wrapper.find('.ai-ask').exists()).toBe(true)
    })
    expect(wrapper.text()).toContain('这一格的值从哪来？')
    expect(wrapper.findAll('.ai-ask__option')).toHaveLength(2)
  })

  /** 验证等待用户回答期间禁用输入框。 */
  it('待回答期间输入框锁着', async () => {
    const wrapper = mountPanel()
    void askUser(ASK)
    await vi.waitFor(() => {
      expect(wrapper.find('textarea').attributes('disabled')).toBeDefined()
    })
  })

  /** 验证选择选项后返回答案、收起选项并恢复输入。 */
  it('点一个选项就把答案交回去，卡片就地收起，输入框解禁', async () => {
    const wrapper = mountPanel()
    const pending = askUser(ASK)
    await vi.waitFor(() => {
      expect(wrapper.find('.ai-ask__option').exists()).toBe(true)
    })

    await wrapper.findAll('.ai-ask__option')[1]?.trigger('click')

    await expect(pending).resolves.toEqual({
      picked: ['dataset'],
      free_text: null,
      is_cancelled: false,
    })
    await vi.waitFor(() => {
      expect(wrapper.find('.ai-ask__option').exists()).toBe(false)
    })
    expect(wrapper.text()).toContain('已选择 台账列')
    expect(wrapper.find('textarea').attributes('disabled')).toBeUndefined()
  })

  /** 验证选择自定义输入时以取消状态结束提问并恢复输入。 */
  it('「我自己说」回一条取消，输入框随即解禁', async () => {
    const wrapper = mountPanel()
    const pending = askUser(ASK)
    await vi.waitFor(() => {
      expect(wrapper.find('.ai-ask__mine').exists()).toBe(true)
    })

    await wrapper.find('.ai-ask__mine').trigger('click')

    await expect(pending).resolves.toMatchObject({ is_cancelled: true })
    await vi.waitFor(() => {
      expect(wrapper.find('textarea').attributes('disabled')).toBeUndefined()
    })
  })

  /** 验证停止对话时挂起的提问以取消状态结束并恢复输入。 */
  it('掐掉回合时挂着的提问被结成取消', async () => {
    const wrapper = mountPanel()
    const pending = askUser(ASK)
    await vi.waitFor(() => {
      expect(wrapper.find('.ai-ask').exists()).toBe(true)
    })

    wrapper.chat.stop()

    await expect(pending).resolves.toMatchObject({ is_cancelled: true })
    await vi.waitFor(() => {
      expect(wrapper.find('textarea').attributes('disabled')).toBeUndefined()
    })
  })

  /** 验证卸载面板时挂起的提问以取消状态结束。 */
  it('卸载时挂着的提问也被结掉，回合不留在半路上', async () => {
    const wrapper = mountPanel()
    const pending = askUser(ASK)
    await vi.waitFor(() => {
      expect(wrapper.find('.ai-ask').exists()).toBe(true)
    })

    scope?.stop()
    await expect(pending).resolves.toMatchObject({ is_cancelled: true })
  })
})
