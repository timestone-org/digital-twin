/** @fileoverview DtPageState 三态优先级与 DtNotice 无障碍角色契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import DtNotice from '../../src/components/DtNotice/DtNotice.vue'
import DtPageState from '../../src/components/DtPageState/DtPageState.vue'

const CONTENT = { default: '<p class="body">数据</p>' } // 正文默认插槽内容

/** 验证 DtPageState 加载、错误、空态与正文渲染优先级。 */
describe('DtPageState', () => {
  /** 验证加载态优先于空态展示。 */
  it('加载中只出加载态，不闪空态', () => {
    const wrapper = mount(DtPageState, {
      props: { loading: true, error: null, empty: true },
      slots: CONTENT,
    })
    expect(wrapper.find('.dt-spinner').exists()).toBe(true)
    expect(wrapper.text()).not.toContain('暂无数据')
  })

  /** 验证错误态展示原因并支持触发重试事件。 */
  it('出错时给原因，并带重试入口', async () => {
    const wrapper = mount(DtPageState, {
      props: { loading: false, error: '网络不可达', empty: true },
      slots: CONTENT,
    })
    expect(wrapper.text()).toContain('加载失败')
    expect(wrapper.text()).toContain('网络不可达')
    await wrapper.find('button').trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
  })

  /** 验证错误态下不渲染正文内容。 */
  it('出错时不渲染正文——半截数据比没有数据更误导', () => {
    const wrapper = mount(DtPageState, {
      props: { loading: false, error: '炸了', empty: false },
      slots: CONTENT,
    })
    expect(wrapper.find('.body').exists()).toBe(false)
  })

  /** 验证空态展示默认文案与可选提示。 */
  it('空列表给空态与可选的提示', () => {
    const wrapper = mount(DtPageState, {
      props: {
        loading: false,
        error: null,
        empty: true,
        emptyHint: '换个筛选条件',
      },
      slots: CONTENT,
    })
    expect(wrapper.text()).toContain('暂无数据')
    expect(wrapper.text()).toContain('换个筛选条件')
  })

  /** 验证空态支持自定义标题与图标。 */
  it('空态标题与图标可以按场景改', () => {
    const wrapper = mount(DtPageState, {
      props: {
        loading: false,
        error: null,
        empty: true,
        emptyTitle: '还没有账号',
        emptyIcon: 'users',
      },
      slots: CONTENT,
    })
    expect(wrapper.text()).toContain('还没有账号')
    expect(wrapper.find('.dt-icon').exists()).toBe(true)
  })

  /** 验证非加载、非错误、非空态时渲染正文。 */
  it('三态都不成立时才渲染正文', () => {
    const wrapper = mount(DtPageState, {
      props: { loading: false, error: null, empty: false },
      slots: CONTENT,
    })
    expect(wrapper.find('.body').exists()).toBe(true)
  })
})

/** 验证 DtNotice 的无障碍角色与插槽渲染。 */
describe('DtNotice', () => {
  /** 验证 danger 语义使用 alert 角色。 */
  it('danger 用 alert：失败要立刻打断读屏', () => {
    const wrapper = mount(DtNotice, { props: { intent: 'danger' } })
    expect(wrapper.attributes('role')).toBe('alert')
  })

  /** 验证非 danger 语义使用 status 角色。 */
  it('其余用 status：成功提示不该打断当前朗读', () => {
    for (const intent of ['info', 'success', 'warning'] as const) {
      const wrapper = mount(DtNotice, { props: { intent } })
      expect(wrapper.attributes('role'), intent).toBe('status')
    }
  })

  /** 验证通知内容通过默认插槽渲染。 */
  it('内容走默认插槽', () => {
    const wrapper = mount(DtNotice, { slots: { default: '已保存' } })
    expect(wrapper.text()).toBe('已保存')
  })
})
