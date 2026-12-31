/** @fileoverview 嵌入错误提示组件展示标题与可读原因的单元测试。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'

import EmbedError from '@/features/embed/EmbedError.vue'

/** 验证 EmbedError 组件的错误提示渲染。 */
describe('EmbedError', () => {
  /** 验证组件以 alert 语义呈现标题与可读失败原因。 */
  it('以 alert 呈现明确标题与后端无关的可读原因', () => {
    const wrapper = mount(EmbedError, {
      props: { message: '嵌入授权已失效，请重新加载' },
    })

    const alert = wrapper.get('[role="alert"]')
    expect(alert.text()).toContain('嵌入页面无法打开')
    expect(alert.text()).toContain('嵌入授权已失效，请重新加载')
  })
})
