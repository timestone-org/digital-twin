/** @fileoverview DtSegmented 的按钮语义、选中态标记、纯图标名称、撑满布局与外观档位契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import type { DtSegmentedOption } from '@dt/contracts'

import DtSegmented from '../../src/components/DtSegmented/DtSegmented.vue'

// 分段控件默认选项列表
const OPTIONS: DtSegmentedOption[] = [
  { value: 'table', label: '表格视图', icon: 'table', iconOnly: true },
  { value: 'card', label: '卡片视图' },
]

/**
 * 挂载 DtSegmented 测试实例。
 * @param modelValue 当前选中选项值
 */
function render(modelValue = 'table') {
  return mount(DtSegmented, { props: { modelValue, options: OPTIONS } })
}

/** 验证 DtSegmented 基础交互与无障碍属性。 */
describe('DtSegmented', () => {
  /** 验证选项数量与按钮节点数量一致。 */
  it('每个选项一个按钮', () => {
    expect(render().findAll('button')).toHaveLength(2)
  })

  /** 验证选中项与未选中项的 aria-pressed 属性。 */
  it('选中项带 aria-pressed=true，其余为 false', () => {
    const pressed = render()
      .findAll('button')
      .map((b) => b.attributes('aria-pressed'))
    expect(pressed).toEqual(['true', 'false'])
  })

  /** 验证纯图标选项保留可访问名称且不渲染可见文本。 */
  it('iconOnly 的项把 label 留给读屏，不是丢掉', () => {
    const first = render().findAll('button')[0]
    expect(first?.attributes('aria-label')).toBe('表格视图')
    expect(first?.text()).toBe('')
  })

  /** 验证普通选项直接渲染标签文字。 */
  it('非 iconOnly 的项直接显示文字', () => {
    expect(render().findAll('button')[1]?.text()).toBe('卡片视图')
  })

  /** 验证点击选项仅抛出更新事件而不自行改变选中态。 */
  it('点击抛值，组件自己不改选中态（受控组件）', async () => {
    const wrapper = render()
    await wrapper.findAll('button')[1]?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([['card']])
    expect(wrapper.findAll('button')[0]?.attributes('aria-pressed')).toBe(
      'true',
    )
  })

  /** 验证分组容器正确绑定可访问名称。 */
  it('分组带可访问名称', () => {
    const wrapper = mount(DtSegmented, {
      props: { modelValue: 'table', options: OPTIONS, ariaLabel: '展示方式' },
    })
    expect(wrapper.find('[role="group"]').attributes('aria-label')).toBe(
      '展示方式',
    )
  })
})

/** 验证撑满容器与激活样式类标记行为。 */
describe('撑满与选中态的标记', () => {
  /** 验证 block 属性控制是否添加撑满修饰类。 */
  it('缺省抱内容宽，给了 block 才撑满', () => {
    expect(render().classes()).not.toContain('dt-segmented--block')
    expect(
      mount(DtSegmented, {
        props: { modelValue: 'table', options: OPTIONS, block: true },
      }).classes(),
    ).toContain('dt-segmented--block')
  })

  /** 验证仅当前选中项添加 is-active 样式类。 */
  it('选中项挂 is-active，其余不挂', () => {
    const active = render('card')
      .findAll('button')
      .map((item) => item.classes().includes('is-active'))

    expect(active).toEqual([false, true])
  })
})

/** 验证控件与页签两种视觉档位及样式对齐契约。 */
describe('两档长相', () => {
  /** 验证默认使用 control 外观档位。 */
  it('缺省是 control：它是控件，与旁边的按钮下拉同属一排', () => {
    expect(render().classes()).toContain('dt-segmented--control')
  })

  /** 验证传入 tabs 时切换为页签外观档位。 */
  it('给了 tabs 就换成页签那一档', () => {
    const wrapper = mount(DtSegmented, {
      props: { modelValue: 'table', options: OPTIONS, variant: 'tabs' },
    })
    expect(wrapper.classes()).toContain('dt-segmented--tabs')
    expect(wrapper.classes()).not.toContain('dt-segmented--control')
  })

  /** 验证 tabs 档位视觉量值与 AppTabNav 保持一致。 */
  it('⚠ tabs 的量值必须与 AppTabNav 逐一对上', () => {
    /**
     * 读取仓库相对路径对应的源码文件内容。
     * @param part 相对于工作目录的文件路径
     */
    const read = (part: string): string =>
      readFileSync(join(process.cwd(), part), 'utf8')
    const style = read('packages/ui/src/components/DtSegmented/DtSegmented.vue')
    const nav = read('app/src/components/layout/AppTabNav.vue')
    expect(style).toContain('$tab-gap: 4px')
    expect(style).toContain('$tab-rule-gap: 8px')
    expect(style).toContain('$tab-py: 6px')
    expect(style).toContain('$tab-px: 12px')
    expect(style).toContain('$tab-fs: 13px')
    expect(nav).toContain('gap-1 border-b border-border-subtle pb-2')
    expect(nav).toContain('rounded-md px-3 py-1.5 text-[13px]')
    expect(style).toContain('background: rgba(var(--accent-primary-rgb), 0.1)')
    expect(nav).toContain('bg-accent-primary/10 text-accent-on-surface')
  })
})
