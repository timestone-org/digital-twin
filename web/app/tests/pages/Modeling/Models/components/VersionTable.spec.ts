/**
 * @fileoverview 模型版本长名称与完整不可用原因。
 */
import type { ModelingTask, ModelingVersionSummary } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { DtIconButton } from '@dt/ui'
import { afterEach, describe, expect, it } from 'vitest'

import VersionTable from '@/pages/Modeling/Models/components/VersionTable.vue'

// 测试用的带长名称与不可用原因的模型版本
const VERSION: ModelingVersionSummary = {
  id: 'v1',
  pipeline_id: 'p1',
  run_id: 'r1',
  version: 3,
  name: 'N'.repeat(128),
  algo: 'linear',
  task: 'regression',
  is_servable: false,
  serving_channel: 'json',
  unservable_reason: `missing_feature_${'K'.repeat(64)}`,
  feature_keys: ['temperature'],
  target_key: 'energy',
  created_by_name: null,
  created_at: '2026-01-01T00:00:00.000Z',
}

/**
 * 挂载模型版本表格测试组件。
 * @param row 待渲染的模型版本摘要行
 */
function open(row: ModelingVersionSummary = VERSION) {
  return mount(VersionTable, {
    attachTo: document.body,
    props: {
      rows: [row],
      view: 'table',
      isLoading: false,
      error: null,
      pagination: { page: 1, size: 200, total: 1 },
    },
    global: {
      stubs: { PermGuard: { props: ['codes'], template: '<slot />' } },
    },
  })
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 校验模型版本表格的类型展示、长文本处理与操作菜单。 */
describe('模型版本长文本', () => {
  /** 校验列表正确显示各类模型任务对应的中文名称。 */
  it.each<{ task: ModelingTask; label: string }>([
    { task: 'regression', label: '回归' },
    { task: 'classification', label: '分类' },
    { task: 'anomaly_detection', label: '异常检测' },
    { task: 'rule_calculation', label: '规则计算' },
  ])('列表明确显示 $task 的模型类型', ({ task, label }) => {
    const wrapper = open({ ...VERSION, task })
    expect(wrapper.findAll('thead th').map((cell) => cell.text())).toContain(
      '模型类型',
    )
    expect(wrapper.findAll('tbody td').map((cell) => cell.text())).toContain(
      label,
    )
    wrapper.unmount()
  })

  /** 校验长名称截断显示并保留完整悬停提示。 */
  it('长名称在列内截断且完整名称可读', () => {
    const wrapper = open()
    const name = wrapper.findAll('tbody td')[0]?.find('[title]')
    expect(name?.exists()).toBe(true)
    expect(name?.text()).toBe(VERSION.name)
    expect(name?.attributes('title')).toBe(VERSION.name)
    expect(name?.classes()).toEqual(
      expect.arrayContaining(['block', 'truncate']),
    )
    wrapper.unmount()
  })

  /** 校验长不可用原因保持完整文本并在状态列内折行。 */
  it('长标识的不可用原因保持全文并在状态列中折行', () => {
    const wrapper = open()
    const reason = wrapper.get('.dt-ml-versions__why [title]')
    expect(reason.text()).toBe(VERSION.unservable_reason)
    expect(reason.attributes('title')).toBe(VERSION.unservable_reason)
    expect(reason.classes()).toEqual(
      expect.arrayContaining(['min-w-0', '[overflow-wrap:anywhere]']),
    )
    expect(wrapper.get('.dt-ml-versions__why').classes()).toContain(
      'max-w-full',
    )
    expect(wrapper.text()).toContain('不可用')
    wrapper.unmount()
  })

  /** 校验点击详情按钮传回原始版本对象。 */
  it('长名称不会改变详情动作传回的版本', async () => {
    const wrapper = open()
    await wrapper.get('button[aria-label="详情"]').trigger('click')
    expect(wrapper.emitted('detail')).toEqual([[VERSION]])
    wrapper.unmount()
  })

  /** 校验高频动作内联展示而低频动作收拢至更多操作菜单。 */
  it('高频业务动作内联展示，低频管理动作收敛进「更多操作」下拉菜单', async () => {
    const row = { ...VERSION, is_servable: true }
    const wrapper = open(row)
    const detail = wrapper
      .findAllComponents(DtIconButton)
      .find((item) => item.props('label') === '详情')
    expect(detail?.props()).toMatchObject({ icon: 'eye', size: 'sm' })
    await wrapper.get('button[aria-label="详情"]').trigger('click')
    expect(wrapper.emitted('detail')).toEqual([[row]])

    for (const label of ['发布模型', '绑公式']) {
      expect(
        wrapper.findAll('button').some((button) => button.text() === label),
      ).toBe(true)
      expect(
        wrapper
          .findAllComponents(DtIconButton)
          .some((button) => button.props('label') === label),
      ).toBe(false)
    }

    const menuActions = [
      ['改名', 'rename'],
      ['移动到文件夹', 'move'],
      ['下线', 'retire'],
      ['删除', 'remove'],
    ] as const
    for (const [label, event] of menuActions) {
      await wrapper.get('button[aria-label="模型更多操作"]').trigger('click')
      await flushPromises()
      const item = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ].find((node) => node.textContent?.trim() === label)
      expect(item).toBeDefined()
      item?.click()
      await flushPromises()
      expect(wrapper.emitted(event)).toEqual([[row]])
    }
    wrapper.unmount()
  })

  /** 校验 720p 下表格最小宽与操作列宽度紧凑收口，避免裁切可用状态徽标。 */
  it('表格最小宽与操作列宽度收紧，减少 720p 下对状态列的遮挡', () => {
    const wrapper = open({ ...VERSION, is_servable: true })
    expect(wrapper.get('table').attributes('style')).toContain('68rem')
    const cols = wrapper.findAll('colgroup col')
    expect(cols.at(-1)?.attributes('style')).toContain('13.5rem')
    wrapper.unmount()
  })

  /** 校验算法列展示中文名称并保留原始编码提示，且表头与时间列宽足以完整显示。 */
  it('算法列映射中文展示名并确保表头与生成时间列宽充足', () => {
    const wrapper = open({
      ...VERSION,
      algo: 'linear_regressor',
      is_servable: true,
    })
    const algoCell = wrapper.findAll('tbody td')[2]
    expect(algoCell?.text()).toContain('线性回归')
    expect(algoCell?.find('[title="linear_regressor"]').exists()).toBe(true)
    const cols = wrapper.findAll('colgroup col')
    expect(cols[5]?.attributes('style')).toContain('6.5rem')
    expect(cols[6]?.attributes('style')).toContain('10.5rem')
    wrapper.unmount()
  })
})
