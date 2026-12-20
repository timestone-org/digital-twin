/** @fileoverview 助手输入区组件测试：验证发送消息后附件预览展开状态自动复位。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import AiAttachmentChip from '@/components/ai/AiAttachmentChip.vue'
import AiComposer from '@/components/ai/AiComposer.vue'
import AiInputBox from '@/components/ai/AiInputBox.vue'
import { newComposeState } from '@/composables/useAiCompose'

/**
 * 构造测试用附件对象。
 * @param name 附件文件名
 */
function file(name: string) {
  return { name, meta: '1 KB', text: '正文', dataUri: '' }
}

/** 验证 AiComposer 的附件预览展开与复位行为。 */
describe('AiComposer 的附件预览', () => {
  /** 验证发送后新增的附件默认处于收起状态。 */
  it('发送后再加一条附件，它是收着的', async () => {
    const compose = newComposeState()
    compose.setAttachments([file('a.txt')])
    const wrapper = mount(AiComposer, {
      props: { compose, running: false },
    })
    wrapper.findComponent(AiAttachmentChip).vm.$emit('toggle')
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(AiAttachmentChip).props('expanded')).toBe(true)
    wrapper.findComponent(AiInputBox).vm.$emit('send')
    await wrapper.vm.$nextTick()
    expect(wrapper.emitted('send')).toHaveLength(1)
    compose.setAttachments([file('b.txt')])
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent(AiAttachmentChip).props('expanded')).toBe(
      false,
    )
  })
})
