/**
 * @fileoverview 大纲搜索框组件测试：验证双向绑定输入、清空按钮显示及框内 Esc 键冒泡控制。
 */
import { defineComponent, h, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'

import OutlineSearchBox from '@/pages/TwinEditor/components/OutlineSearchBox.vue'

/**
 * 挂载搜索框组件。
 * @param modelValue 初始搜索词
 */
function render(modelValue = '') {
  return mount(OutlineSearchBox, { props: { modelValue } })
}

/** 搜索框输入与清空按钮测试。 */
describe('输入', () => {
  /** 验证输入文本更新绑定值。 */
  it('敲字回写 v-model', async () => {
    const wrapper = render()

    await wrapper.get('input').setValue('温度')

    expect(wrapper.emitted('update:modelValue')).toEqual([['温度']])
  })

  /** 验证有搜索词时显示清空按钮且点击后清空。 */
  it('有词时给「×」，点了清空', async () => {
    const wrapper = render('温度')

    await wrapper.get('[data-test="outline-search-clear"]').trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
  })

  /** 验证搜索词为空时不显示清空按钮。 */
  it('空词时不画「×」', () => {
    expect(render().find('[data-test="outline-search-clear"]').exists()).toBe(
      false,
    )
  })
})

/** 搜索框内 Esc 键行为测试。 */
describe('框内 Esc', () => {
  /**
   * 挂载带外层键盘监听的搜索框宿主。
   * @param modelValue 初始搜索词
   */
  function renderWithProbe(modelValue: string) {
    const probe = vi.fn()
    const host = defineComponent({
      /** 提供搜索词响应式状态并渲染监听外层。 */
      setup() {
        const query = ref(modelValue)
        return () =>
          h('div', { onKeydown: probe }, [
            h(OutlineSearchBox, {
              modelValue: query.value,
              'onUpdate:modelValue': (next: string) => {
                query.value = next
              },
            }),
          ])
      },
    })
    return { wrapper: mount(host), probe }
  }

  /** 验证有词时按 Esc 清空搜索词并阻止冒泡。 */
  it('有词时 Esc 清词，且不冒泡到页面', async () => {
    const { wrapper, probe } = renderWithProbe('温度')

    await wrapper.get('input').trigger('keydown', { key: 'Escape' })

    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('')
    expect(probe).not.toHaveBeenCalled()
  })

  /** 验证空词时按 Esc 允许事件冒泡。 */
  it('空词时 Esc 原样放行给页面', async () => {
    const { wrapper, probe } = renderWithProbe('')

    await wrapper.get('input').trigger('keydown', { key: 'Escape' })

    expect(probe).toHaveBeenCalled()
  })

  /** 验证按下其他按键不清词且正常冒泡。 */
  it('别的键不清词也照常冒泡', async () => {
    const { wrapper, probe } = renderWithProbe('温度')

    await wrapper.get('input').trigger('keydown', { key: 'a' })

    expect(wrapper.get<HTMLInputElement>('input').element.value).toBe('温度')
    expect(probe).toHaveBeenCalled()
  })
})
