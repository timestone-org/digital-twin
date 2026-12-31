/**
 * @fileoverview 报告快捷插入栏契约：高频插入项直显，窄栏将低频插入项收进更多浮层且保留事件。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import QuickInsertBar from '@/pages/Reports/Editor/components/QuickInsertBar.vue'

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证报告快捷插入栏在宽栏与窄栏下的布局和事件。 */
describe('QuickInsertBar', () => {
  /** 验证宽栏下直接展示全部插入项与版式按钮并触发事件。 */
  it('宽栏下全部插入项与版式按钮直接显示并触发对应事件', async () => {
    const wrapper = mount(QuickInsertBar, {
      attachTo: document.body,
      props: {
        page: { size: 'A4', orientation: 'portrait' },
        disabled: false,
        maxWidth: 900,
      },
    })

    expect(wrapper.text()).toContain('A4 纵向')
    for (const label of [
      '折线图',
      '柱状图',
      '饼图',
      '表格',
      '指标',
      '条件',
      '分页符',
      '目录',
      '版式',
    ]) {
      await wrapper
        .findAll('button')
        .find((item) => item.text() === label)
        ?.trigger('click')
    }

    expect(wrapper.emitted('insertNode')).toEqual([
      ['line'],
      ['bar'],
      ['pie'],
      ['dsTable'],
      ['metricRef'],
      ['condText'],
    ])
    expect(wrapper.emitted('insertPageBreak')).toHaveLength(1)
    expect(wrapper.emitted('insertToc')).toHaveLength(1)
    expect(wrapper.emitted('openPage')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证窄栏下将低频插入项收进更多浮层并可触发。 */
  it('窄栏下保留高频插入项与版式，低频项收进更多浮层可点击触发', async () => {
    const wrapper = mount(QuickInsertBar, {
      attachTo: document.body,
      props: {
        page: { size: 'A4', orientation: 'landscape' },
        disabled: false,
        maxWidth: 160,
      },
    })

    expect(wrapper.text()).toContain('A4 横向')
    expect(
      wrapper.findAll('button').some((item) => item.text() === '版式'),
    ).toBe(true)
    expect(
      wrapper.findAll('button').some((item) => item.text() === '目录'),
    ).toBe(false)

    for (const id of ['pie', 'pageBreak', 'toc']) {
      await wrapper
        .get('[data-test="toolbar-overflow-trigger"]')
        .trigger('click')
      await flushPromises()
      document.body
        .querySelector<HTMLButtonElement>(
          `[data-toolbar-overflow-item="${id}"]`,
        )
        ?.click()
      await flushPromises()
    }
    expect(wrapper.emitted('insertNode')).toEqual([['pie']])
    expect(wrapper.emitted('insertPageBreak')).toHaveLength(1)
    expect(wrapper.emitted('insertToc')).toHaveLength(1)
    wrapper.unmount()
  })
})
