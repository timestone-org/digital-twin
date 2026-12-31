/** @fileoverview 视点面板的当前项标记、全名提示与快捷键展示契约。 */
import { normalizeTwinConfig, type TwinCamera } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import TwinViewpointBar from '../src/TwinViewpointBar.vue'

// 示例视点列表
const CAMERAS = [
  { id: 'c1', name: '动力中心标准视点' },
  { id: 'c2', name: '全览视点' },
  { id: 'c3' },
]

/**
 * 规范化测试用视点配置列表。
 * @param raw 原始视点配置数组
 */
function camerasOf(raw: unknown[] = CAMERAS): TwinCamera[] {
  return normalizeTwinConfig({ cameras: raw }).cameras
}

/**
 * 挂载视点栏测试组件。
 * @param activeId 当前激活的视点 ID
 * @param keyboard 是否启用数字快捷键提示
 * @param items 视点列表
 */
function render(
  activeId = '',
  keyboard = true,
  items: TwinCamera[] = camerasOf(),
) {
  return mount(TwinViewpointBar, {
    props: { items, activeId, mode: 'buttons', keyboard },
  })
}

/** 视点栏组件包装器类型。 */
type Wrapper = ReturnType<typeof render>

/**
 * 获取视点栏中的所有视点按钮节点。
 * @param wrapper 组件包装器
 */
function rows(wrapper: Wrapper) {
  return wrapper.findAll('.twin-viewpoints__btn')
}

/** 验证当前视点的选中状态标记与无障碍属性。 */
describe('当前视点', () => {
  /** 验证仅当前视点带有选中类名与 aria-pressed。 */
  it('只有当前那一行带上标记与 aria-pressed', () => {
    const wrapper = render('c2')

    const pressed = rows(wrapper).map((row) => row.attributes('aria-pressed'))
    expect(pressed).toEqual(['false', 'true', 'false'])
    expect(
      rows(wrapper).map((row) =>
        row.classes().includes('twin-viewpoints__btn--now'),
      ),
    ).toEqual([false, true, false])
  })

  /** 验证未选择任何视点时不标记当前项。 */
  it('还没切过时一行都不算当前', () => {
    const wrapper = render()

    expect(
      rows(wrapper).some((row) =>
        row.classes().includes('twin-viewpoints__btn--now'),
      ),
    ).toBe(false)
  })
})

/** 验证视点序号与名称的独立展示及默认名称兜底。 */
describe('序号与名字分开', () => {
  /** 验证序号与名称分别位于独立节点中。 */
  it('序号在自己那一格里，不和名字连成一串', () => {
    const wrapper = render()
    const first = rows(wrapper)[0]

    expect(first?.find('.twin-viewpoints__index').text()).toBe('1')
    expect(first?.find('.twin-viewpoints__name').text()).toBe(
      '动力中心标准视点',
    )
  })

  /** 验证未命名视点按序号展示默认名称。 */
  it('没起名的视点按序号叫，不留一行空白', () => {
    const wrapper = render()

    expect(rows(wrapper)[2]?.find('.twin-viewpoints__name').text()).toBe(
      '视点 3',
    )
  })
})

/** 验证视点按钮的悬停全名提示与数字快捷键语义。 */
describe('悬停提示与快捷键', () => {
  /** 验证提示文本包含视点全名与对应快捷键说明。 */
  it('提示里带全名，截断的那半靠它读得到', () => {
    const wrapper = render()

    expect(rows(wrapper)[0]?.attributes('title')).toBe(
      '动力中心标准视点（数字键 1）',
    )
  })

  /** 验证关闭快捷键时提示仅保留名称且省略 aria-keyshortcuts。 */
  it('快捷键关着时提示只剩名字，也不写 aria-keyshortcuts', () => {
    const wrapper = render('', false)
    const first = rows(wrapper)[0]

    expect(first?.attributes('title')).toBe('动力中心标准视点')
    expect(first?.attributes('aria-keyshortcuts')).toBeUndefined()
  })

  /** 验证启用快捷键时向读屏暴露数字键映射。 */
  it('开着时把数字键报给读屏', () => {
    const wrapper = render()

    expect(
      rows(wrapper).map((row) => row.attributes('aria-keyshortcuts')),
    ).toEqual(['1', '2', '3'])
  })

  /** 验证第 10 个及以上视点不声明数字键快捷键。 */
  it('第 10 个视点起不再提数字键', () => {
    const many = camerasOf(
      Array.from({ length: 10 }, (_, index) => ({ id: `c${index}` })),
    )
    const wrapper = render('', true, many)

    const shortcuts = rows(wrapper).map((row) =>
      row.attributes('aria-keyshortcuts'),
    )
    expect(shortcuts[8]).toBe('9')
    expect(shortcuts[9]).toBeUndefined()
    expect(rows(wrapper)[9]?.attributes('title')).toBe('视点 10')
  })
})

/** 验证点击视点按钮时的事件上报。 */
describe('点选', () => {
  /** 验证点击按钮时抛出对应视点 ID。 */
  it('点一行抛出那个视点的 id', async () => {
    const wrapper = render()

    await rows(wrapper)[1]?.trigger('click')

    expect(wrapper.emitted('pick')).toEqual([['c2']])
  })
})

/** 验证下拉模式下的触发器与浮层宽度透传。 */
describe('下拉模式宽度', () => {
  /** 验证默认 auto 浮层宽度及自定义选择框、列表宽度与位置透传。 */
  it('默认将 DtSelect 浮层设成 auto 并按配置透传选择框与列表宽度', () => {
    const autoBar = mount(TwinViewpointBar, {
      props: {
        items: camerasOf(),
        activeId: 'c1',
        mode: 'dropdown',
        keyboard: false,
      },
    })
    expect(autoBar.find('.twin-viewpoints').attributes('style')).toBeUndefined()
    expect(autoBar.getComponent({ name: 'DtSelect' }).props('display')).toEqual(
      {
        placeholder: '选择视点',
        menuWidth: 'auto',
      },
    )

    const sizedBar = mount(TwinViewpointBar, {
      props: {
        items: camerasOf(),
        activeId: 'c1',
        mode: 'dropdown',
        keyboard: false,
        dropdownWidth: 168,
        menuWidth: 210,
        placement: 'top',
      },
    })
    expect(sizedBar.find('.twin-viewpoints').attributes('style')).toContain(
      '--viewpoint-dropdown-width: 168px',
    )
    expect(
      sizedBar.getComponent({ name: 'DtSelect' }).props('display'),
    ).toEqual({
      placeholder: '选择视点',
      menuWidth: 210,
      placement: 'top',
    })
  })
})
