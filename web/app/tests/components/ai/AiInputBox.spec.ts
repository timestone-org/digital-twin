/**
 * @fileoverview 助手输入框组件测试：验证运行态停止按钮切换、发送按钮禁用控制、事件派发与附件槽条件渲染。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { h } from 'vue'

import AiInputBox from '@/components/ai/AiInputBox.vue'

/** 验证 AiInputBox 的按钮切换、事件与插槽行为。 */
describe('AiInputBox', () => {
  /** 验证运行态显示停止按钮及默认无障碍标签。 */
  it('跑着回合时是停止键，读屏名缺省是「停止这个回合」', () => {
    const wrapper = mount(AiInputBox, {
      props: { running: true, canSend: false },
    })

    expect(wrapper.find('button[aria-label="停止本轮对话"]').exists()).toBe(
      true,
    )
    expect(wrapper.find('button[aria-label="发送"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('正在处理')
  })

  /** 验证停止按钮的无障碍标签遵循 stopLabel 属性。 */
  it('停止键的读屏名随 stopLabel 走', () => {
    const wrapper = mount(AiInputBox, {
      props: { running: true, canSend: false, stopLabel: '停止' },
    })

    expect(wrapper.find('button[aria-label="停止"]').exists()).toBe(true)
  })

  /** 验证发送按钮的禁用状态受 canSend 属性控制。 */
  it('canSend 为假时发送键禁用，为真时可点', async () => {
    const wrapper = mount(AiInputBox, {
      props: { running: false, canSend: false },
    })
    /** 查找发送按钮节点。 */
    const send = () => wrapper.find('button[aria-label="发送"]')

    expect(send().attributes('disabled')).toBeDefined()

    await wrapper.setProps({ canSend: true })
    expect(send().attributes('disabled')).toBeUndefined()
  })

  /** 验证点击发送与停止按钮分别触发对应事件。 */
  it('点发送往外报 send，点停止往外报 stop', async () => {
    const wrapper = mount(AiInputBox, {
      props: { running: false, canSend: true },
    })

    await wrapper.find('button[aria-label="发送"]').trigger('click')
    expect(wrapper.emitted('send')).toHaveLength(1)

    await wrapper.setProps({ running: true })
    await wrapper.find('button[aria-label="停止本轮对话"]').trigger('click')
    expect(wrapper.emitted('stop')).toHaveLength(1)
  })

  /** 验证仅在提供附件插槽时渲染附件列表容器。 */
  it('没给附件槽就不渲染那条 ul，给了才有', () => {
    const bare = mount(AiInputBox, {
      props: { running: false, canSend: false },
    })
    expect(bare.find('ul.ai-inputbox__files').exists()).toBe(false)

    const withFiles = mount(AiInputBox, {
      props: { running: false, canSend: false },
      slots: { files: () => h('li', '点表.csv') },
    })
    expect(withFiles.find('ul.ai-inputbox__files').exists()).toBe(true)
    expect(withFiles.text()).toContain('点表.csv')
  })
})
