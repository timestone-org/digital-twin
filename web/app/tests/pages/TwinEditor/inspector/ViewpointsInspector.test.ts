/**
 * @fileoverview 验证视点切换检查器的空清单全部显示语义、勾选排序、悬空项保留与下拉宽度配置契约。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinCamera, TwinViewpointSwitcher } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ViewpointsInspector from '@/pages/TwinEditor/components/inspector/ViewpointsInspector.vue'

// 测试用基准配置
const CONFIG = normalizeTwinConfig({
  cameras: [
    { id: 'c1', name: '全景' },
    { id: 'c2', name: '俯视' },
    { id: 'c3', name: '' },
  ],
})

const CAMERAS: readonly TwinCamera[] = CONFIG.cameras // 测试用视点列表

/**
 * 构造归一化后的视点切换配置。
 * @param over 需要覆盖的配置字段
 */
function makeSwitcher(
  over: Record<string, unknown> = {},
): TwinViewpointSwitcher {
  return normalizeTwinConfig({ viewpoints: { enabled: true, ...over } })
    .viewpoints
}

/**
 * 挂载视点切换检查器组件。
 * @param modelValue 初始视点切换配置
 * @param cameras 可选的视点列表
 */
function mountSwitcher(
  modelValue: TwinViewpointSwitcher = makeSwitcher(),
  cameras: readonly TwinCamera[] = CAMERAS,
) {
  return mount(ViewpointsInspector, { props: { modelValue, cameras } })
}

/** 视点切换检查器组件包装器类型。 */
type Wrapper = ReturnType<typeof mountSwitcher>

/**
 * 读取最后一次写回的视点切换配置。
 * @param wrapper 组件包装器
 */
function lastSwitcher(wrapper: Wrapper): TwinViewpointSwitcher {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回视点切换')
  return events[events.length - 1]?.[0] as TwinViewpointSwitcher
}

/**
 * 按标签文本查找开关包装器。
 * @param wrapper 组件包装器
 * @param label 开关文案
 */
function switchByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAll('button[role="switch"]')
    .find((item) => item.text() === label)
  if (!found) throw new Error(`没有名为「${label}」的开关`)
  return found
}

/**
 * 按序号查找复选框包装器。
 * @param wrapper 组件包装器
 * @param index 复选框下标
 */
function checkboxAt(wrapper: Wrapper, index: number) {
  const found = wrapper.findAll('input[type="checkbox"]')[index]
  if (!found) throw new Error(`没有第 ${index} 个勾选框`)
  return found
}

/**
 * 按无障碍标签查找图标按钮。
 * @param wrapper 组件包装器
 * @param label 按钮无障碍标签
 */
function iconButton(wrapper: Wrapper, label: string) {
  const found = wrapper.find(`button[aria-label="${label}"]`)
  if (!found.exists()) throw new Error(`没有「${label}」`)
  return found
}

/** 验证空清单代表全部显示以及切回全部显示的契约。 */
describe('空清单这一档', () => {
  /** 验证空清单时说明按列表顺序显示全部视点。 */
  it('清单为空时说明它是「全部显示」而不是「一个都不显示」', () => {
    const wrapper = mountSwitcher()

    expect(
      switchByLabel(wrapper, '全部显示（按视点列表的顺序）').text(),
    ).toContain('全部显示')
    expect(wrapper.text()).toContain('未指定视点时，按列表顺序显示全部视点')
  })

  /** 验证界面指引用户通过总开关隐藏切换控件。 */
  it('要整个藏起来得关掉切换控件，界面上指明这条路', () => {
    const wrapper = mountSwitcher()

    expect(wrapper.text()).toContain('如需隐藏切换控件，请关闭上方的显示开关')
  })

  /** 验证关闭全部显示开关会将现有视点填入清单。 */
  it('关掉「全部显示」时把现有视点铺进清单，不留一个空清单', async () => {
    const wrapper = mountSwitcher()

    await switchByLabel(wrapper, '全部显示（按视点列表的顺序）').trigger(
      'click',
    )

    expect(lastSwitcher(wrapper).items).toEqual(['c1', 'c2', 'c3'])
  })

  /** 验证非空清单时提示取消全选后恢复显示全部视点。 */
  it('取消全部选择后，将恢复显示所有视点，界面上先把这件事说在前面', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    expect(wrapper.text()).toContain('取消全部选择后，将恢复显示所有视点')
  })

  /** 验证取消最后一个勾选会写回空清单。 */
  it('勾掉最后一个确实退回空清单', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    await checkboxAt(wrapper, 0).setValue(false)

    expect(lastSwitcher(wrapper).items).toEqual([])
  })
})

/** 验证视点勾选、排序、悬空项提示与空态契约。 */
describe('挑视点', () => {
  /** 验证已勾选视点排在列表前方。 */
  it('只能从现有视点里勾，勾中的排在前面', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c2'] }))

    const labels = wrapper.findAll('li').map((item) => item.text())
    expect(labels[0]).toContain('俯视')
    expect(labels).toHaveLength(3)
  })

  /** 验证未命名视点显示占位名称。 */
  it('没名字的视点也认得出来，不显示成一片空白', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c3'] }))

    expect(wrapper.text()).toContain('未命名视点')
  })

  /** 验证勾选视点会追加到清单末尾。 */
  it('勾上一个追加进清单末尾', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    await checkboxAt(wrapper, 1).setValue(true)

    expect(lastSwitcher(wrapper).items).toEqual(['c1', 'c2'])
  })

  /** 验证上下移按钮调整清单项顺序。 */
  it('顺序就是运行态的显示序，能挪', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', 'c2'] }))

    await iconButton(wrapper, '下移 全景').trigger('click')

    expect(lastSwitcher(wrapper).items).toEqual(['c2', 'c1'])
  })

  /** 验证调整顺序时保留指向已删除视点的悬空项。 */
  it('挪一位不会顺手清掉指向已删视点的那一项', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', '没了', 'c2'] }))

    await iconButton(wrapper, '下移 全景').trigger('click')

    const items = lastSwitcher(wrapper).items
    expect(items).toContain('没了')
    expect(items.indexOf('c2')).toBeLessThan(items.indexOf('c1'))
  })

  /** 验证首项禁用上移且末项禁用下移。 */
  it('第一个不给上移、最后一个不给下移', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', 'c2'] }))

    expect(
      iconButton(wrapper, '上移 全景').attributes('disabled'),
    ).toBeDefined()
    expect(
      iconButton(wrapper, '下移 俯视').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证未勾选视点行的上下移按钮均禁用。 */
  it('没勾中的行不给挪', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    expect(
      iconButton(wrapper, '上移 俯视').attributes('disabled'),
    ).toBeDefined()
    expect(
      iconButton(wrapper, '下移 俯视').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证存在悬空视点标识时提示已删除数量。 */
  it('指向已删视点的清单项要报出来，而不是静默少一项', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', '没了'] }))

    expect(wrapper.text()).toContain('1 个视点已删除')
  })

  /** 验证无视点时展示行内空态提示。 */
  it('一个视点都没有时给去加一个的说法', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }), [])

    const empty = wrapper.get('.dt-empty--inline')
    expect(empty.text()).toContain('尚未配置视点')
    expect(empty.find('svg').exists()).toBe(false)
  })
})

/** 验证视点切换控件形态、键盘开关与下拉宽度契约。 */
describe('控件本身', () => {
  /** 验证关闭切换控件时隐藏形态与键盘开关。 */
  it('关掉整个控件时形态与键盘开关一起收起来', () => {
    const wrapper = mountSwitcher(makeSwitcher({ enabled: false }))

    expect(wrapper.text()).not.toContain('按钮组')
    expect(wrapper.text()).not.toContain('启用键盘切换')
  })

  /** 验证控件形态选项包含按钮组与下拉。 */
  it('形态的选项从常量联合生成', () => {
    const wrapper = mountSwitcher()

    expect(wrapper.text()).toContain('按钮组')
    expect(wrapper.text()).toContain('下拉')
  })

  /** 验证切换键盘开关写回新对象且不修改原 props。 */
  it('开关整份写回，不就地改 props', async () => {
    const switcher = makeSwitcher({ items: ['c1'] })
    const wrapper = mountSwitcher(switcher)

    await switchByLabel(wrapper, '启用键盘切换').trigger('click')

    const next = lastSwitcher(wrapper)
    expect(next.keyboard).toBe(true)
    expect(next.items).toEqual(['c1'])
    expect(switcher.keyboard).toBe(false)
  })

  /** 验证下拉模式展示并分别写回选择框与列表宽度。 */
  it('下拉模式下展示选择框与下拉列表宽度输入并分别写回', async () => {
    const buttonsWrapper = mountSwitcher(makeSwitcher({ mode: 'buttons' }))
    expect(buttonsWrapper.text()).not.toContain('选择框宽度')

    const dropdownWrapper = mountSwitcher(
      makeSwitcher({ mode: 'dropdown', dropdownWidth: 168, menuWidth: 210 }),
    )
    const inputs = dropdownWrapper.findAll('input[role="spinbutton"]')
    expect(inputs).toHaveLength(2)
    expect((inputs[0]?.element as HTMLInputElement).value).toBe('168')
    expect((inputs[1]?.element as HTMLInputElement).value).toBe('210')

    await inputs[1]?.setValue('240')
    expect(lastSwitcher(dropdownWrapper).menuWidth).toBe(240)

    await dropdownWrapper.setProps({
      modelValue: lastSwitcher(dropdownWrapper),
    })
    await inputs[0]?.setValue('')
    expect(lastSwitcher(dropdownWrapper).dropdownWidth).toBeNull()
    expect(lastSwitcher(dropdownWrapper).menuWidth).toBe(240)
  })
})
