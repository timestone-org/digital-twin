/**
 * @fileoverview 契约：视点切换检查器把「空清单 = 全部显示」摆在明面上。
 *
 * ⚠ `items` 空数组不是「一个都不显示」，而是按 `cameras` 的文档序全显示；
 * 不说清楚的话，用户勾空清单之后会以为自己已经把控件藏起来了。
 * ⚠ 清单里挑到不存在的视点会静默不显示，所以只许从 `cameras` 里勾，
 * 删过视点留下的悬空 id 单独报出来。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinCamera, TwinViewpointSwitcher } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ViewpointsInspector from '@/pages/TwinEditor/components/inspector/ViewpointsInspector.vue'

const CONFIG = normalizeTwinConfig({
  cameras: [
    { id: 'c1', name: '全景' },
    { id: 'c2', name: '俯视' },
    { id: 'c3', name: '' },
  ],
})

const CAMERAS: readonly TwinCamera[] = CONFIG.cameras

function makeSwitcher(
  over: Record<string, unknown> = {},
): TwinViewpointSwitcher {
  return normalizeTwinConfig({ viewpoints: { enabled: true, ...over } })
    .viewpoints
}

function mountSwitcher(
  modelValue: TwinViewpointSwitcher = makeSwitcher(),
  cameras: readonly TwinCamera[] = CAMERAS,
) {
  return mount(ViewpointsInspector, { props: { modelValue, cameras } })
}

type Wrapper = ReturnType<typeof mountSwitcher>

function lastSwitcher(wrapper: Wrapper): TwinViewpointSwitcher {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.length) throw new Error('没有整份写回视点切换')
  return events[events.length - 1]?.[0] as TwinViewpointSwitcher
}

function switchByLabel(wrapper: Wrapper, label: string) {
  const found = wrapper
    .findAll('button[role="switch"]')
    .find((item) => item.text() === label)
  if (!found) throw new Error(`没有名为「${label}」的开关`)
  return found
}

function checkboxAt(wrapper: Wrapper, index: number) {
  const found = wrapper.findAll('input[type="checkbox"]')[index]
  if (!found) throw new Error(`没有第 ${index} 个勾选框`)
  return found
}

function iconButton(wrapper: Wrapper, label: string) {
  const found = wrapper.find(`button[aria-label="${label}"]`)
  if (!found.exists()) throw new Error(`没有「${label}」`)
  return found
}

describe('空清单这一档', () => {
  it('清单为空时说明它是「全部显示」而不是「一个都不显示」', () => {
    const wrapper = mountSwitcher()

    expect(
      switchByLabel(wrapper, '全部显示（按视点列表的顺序）').text(),
    ).toContain('全部显示')
    expect(wrapper.text()).toContain('未指定视点时，按列表顺序显示全部视点')
  })

  it('要整个藏起来得关掉切换控件，界面上指明这条路', () => {
    const wrapper = mountSwitcher()

    expect(wrapper.text()).toContain('如需隐藏切换控件，请关闭上方的显示开关')
  })

  it('关掉「全部显示」时把现有视点铺进清单，不留一个空清单', async () => {
    const wrapper = mountSwitcher()

    await switchByLabel(wrapper, '全部显示（按视点列表的顺序）').trigger(
      'click',
    )

    expect(lastSwitcher(wrapper).items).toEqual(['c1', 'c2', 'c3'])
  })

  it('取消全部选择后，将恢复显示所有视点，界面上先把这件事说在前面', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    expect(wrapper.text()).toContain('取消全部选择后，将恢复显示所有视点')
  })

  it('勾掉最后一个确实退回空清单', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    await checkboxAt(wrapper, 0).setValue(false)

    expect(lastSwitcher(wrapper).items).toEqual([])
  })
})

describe('挑视点', () => {
  it('只能从现有视点里勾，勾中的排在前面', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c2'] }))

    const labels = wrapper.findAll('li').map((item) => item.text())
    expect(labels[0]).toContain('俯视')
    expect(labels).toHaveLength(3)
  })

  it('没名字的视点也认得出来，不显示成一片空白', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c3'] }))

    expect(wrapper.text()).toContain('未命名视点')
  })

  it('勾上一个追加进清单末尾', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    await checkboxAt(wrapper, 1).setValue(true)

    expect(lastSwitcher(wrapper).items).toEqual(['c1', 'c2'])
  })

  it('顺序就是运行态的显示序，能挪', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', 'c2'] }))

    await iconButton(wrapper, '下移 全景').trigger('click')

    expect(lastSwitcher(wrapper).items).toEqual(['c2', 'c1'])
  })

  // ⚠ 按可见清单整份重写 items 会顺手抹掉悬空 id，连带上面那句警告一起消失——
  //   用户只是点了一下上移，却在毫无提示的情况下丢掉一条待处理的记录
  it('挪一位不会顺手清掉指向已删视点的那一项', async () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', '没了', 'c2'] }))

    await iconButton(wrapper, '下移 全景').trigger('click')

    const items = lastSwitcher(wrapper).items
    expect(items).toContain('没了')
    expect(items.indexOf('c2')).toBeLessThan(items.indexOf('c1'))
  })

  it('第一个不给上移、最后一个不给下移', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', 'c2'] }))

    expect(
      iconButton(wrapper, '上移 全景').attributes('disabled'),
    ).toBeDefined()
    expect(
      iconButton(wrapper, '下移 俯视').attributes('disabled'),
    ).toBeDefined()
  })

  it('没勾中的行不给挪', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }))

    expect(
      iconButton(wrapper, '上移 俯视').attributes('disabled'),
    ).toBeDefined()
    expect(
      iconButton(wrapper, '下移 俯视').attributes('disabled'),
    ).toBeDefined()
  })

  it('指向已删视点的清单项要报出来，而不是静默少一项', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1', '没了'] }))

    expect(wrapper.text()).toContain('1 个视点已删除')
  })

  it('一个视点都没有时给去加一个的说法', () => {
    const wrapper = mountSwitcher(makeSwitcher({ items: ['c1'] }), [])

    // 面板寸土寸金：空态走行内单行档，不带图标
    const empty = wrapper.get('.dt-empty--inline')
    expect(empty.text()).toContain('尚未配置视点')
    expect(empty.find('svg').exists()).toBe(false)
  })
})

describe('控件本身', () => {
  it('关掉整个控件时形态与键盘开关一起收起来', () => {
    const wrapper = mountSwitcher(makeSwitcher({ enabled: false }))

    expect(wrapper.text()).not.toContain('按钮组')
    expect(wrapper.text()).not.toContain('启用键盘切换')
  })

  it('形态的选项从常量联合生成', () => {
    const wrapper = mountSwitcher()

    expect(wrapper.text()).toContain('按钮组')
    expect(wrapper.text()).toContain('下拉')
  })

  it('开关整份写回，不就地改 props', async () => {
    const switcher = makeSwitcher({ items: ['c1'] })
    const wrapper = mountSwitcher(switcher)

    await switchByLabel(wrapper, '启用键盘切换').trigger('click')

    const next = lastSwitcher(wrapper)
    expect(next.keyboard).toBe(true)
    expect(next.items).toEqual(['c1'])
    expect(switcher.keyboard).toBe(false)
  })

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
