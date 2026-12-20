/** @fileoverview DtDateTimeInput 的时区换算、上下界约束、表单契约与日历浮层测试。 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import DtDateTimeInput from '../../src/components/DtDateTimeInput/DtDateTimeInput.vue'

const SHANGHAI = 'Asia/Shanghai' // UTC+8，无夏令时

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.unstubAllEnvs()
  document.body.innerHTML = ''
})

/**
 * 在上海时区环境下挂载 DtDateTimeInput 组件。
 * @param props 可选的组件属性覆写
 */
function mountInShanghai(props: Record<string, unknown> = {}) {
  vi.stubEnv('TZ', SHANGHAI)
  return mount(DtDateTimeInput, { props, attachTo: document.body })
}

/** 验证 UTC 与本地时间之间的输入输出换算行为。 */
describe('DtDateTimeInput 取值换算', () => {
  /** 验证传入的 UTC 值渲染为本地时间文本。 */
  it('UTC 的 modelValue 渲染成本地时', () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    expect(wrapper.find('input').element.value).toBe('2026-08-12T10:55')
  })

  /** 验证用户输入本地时间时发出对应的 UTC 字符串。 */
  it('用户输入本地时，emit 出去的是 UTC', async () => {
    const wrapper = mountInShanghai()
    await wrapper.find('input').setValue('2026-08-12T10:55')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-12T02:55:00.000Z'],
    ])
  })

  /** 验证未提供值时输入框为空。 */
  it('没有取值时输入框是空的', () => {
    const wrapper = mountInShanghai()
    expect(wrapper.find('input').element.value).toBe('')
  })

  /** 验证清空输入框时发出空字符串。 */
  it('清空输入框 emit 空串，而不是一个坏时刻', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    await wrapper.find('input').setValue('')
    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
  })

  /** 验证输入格式不完整时发出空字符串。 */
  it('输入不成形状时 emit 空串，不把半成品抛给上层', async () => {
    const wrapper = mountInShanghai()
    await wrapper.find('input').setValue('2026-08-12T10')
    expect(wrapper.emitted('update:modelValue')).toEqual([['']])
  })

  /** 验证无法解析的外部值渲染为空字符串。 */
  it('解析不出的 modelValue 渲染成空而不是 Invalid Date', () => {
    const wrapper = mountInShanghai({ modelValue: '不是时刻' })
    expect(wrapper.find('input').element.value).toBe('')
  })

  /** 验证外部更新 UTC 值时输入框同步刷新显示。 */
  it('父组件回写新的 UTC 值时显示跟着走', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    await wrapper.setProps({ modelValue: '2026-08-12T03:55:00.000Z' })
    expect(wrapper.find('input').element.value).toBe('2026-08-12T11:55')
  })
})

/** 验证时间上下界与输入步长属性映射。 */
describe('DtDateTimeInput 上下界', () => {
  /** 验证 min 与 max 按本地时间写入原生输入属性。 */
  it('min 与 max 同样按本地时落到原生属性上', () => {
    const wrapper = mountInShanghai({
      min: '2026-08-12T00:00:00.000Z',
      max: '2026-08-12T12:00:00.000Z',
    })
    const input = wrapper.find('input')
    expect(input.attributes('min')).toBe('2026-08-12T08:00')
    expect(input.attributes('max')).toBe('2026-08-12T20:00')
  })

  /** 验证未设置上下界时不输出对应属性。 */
  it('没给上下界时属性不出现', () => {
    const input = mountInShanghai().find('input')
    expect(input.attributes('min')).toBeUndefined()
    expect(input.attributes('max')).toBeUndefined()
  })

  /** 验证输入步长固定为一分钟。 */
  it('步长固定到分钟：秒不该出现在这个控件里', () => {
    expect(mountInShanghai().find('input').attributes('step')).toBe('60')
  })
})

/** 验证标签关联、提示、校验状态、禁用与原生属性透传。 */
describe('DtDateTimeInput 表单契约', () => {
  /** 验证 label 与输入框通过 id 关联。 */
  it('label 与输入框通过 id 关联', () => {
    const wrapper = mountInShanghai({ label: '起始时间' })
    const id = wrapper.find('input').attributes('id')
    expect(wrapper.find('label').attributes('for')).toBe(id)
  })

  /** 验证提示文案通过 aria-describedby 关联。 */
  it('hint 经 aria-describedby 关联', () => {
    const wrapper = mountInShanghai({ hint: '按分钟取值' })
    const described = wrapper.find('input').attributes('aria-describedby')
    expect(wrapper.find(`#${described}`).text()).toBe('按分钟取值')
  })

  /** 验证错误态设置 aria-invalid 并使用 alert 角色播报。 */
  it('error 时标 aria-invalid，并用 role=alert 播报', () => {
    const wrapper = mountInShanghai({ error: '起始时间不能晚于结束时间' })
    expect(wrapper.find('input').attributes('aria-invalid')).toBe('true')
    expect(wrapper.find('[role="alert"]').text()).toBe(
      '起始时间不能晚于结束时间',
    )
    expect(wrapper.find('.dt-datetime').classes()).toContain(
      'dt-datetime--invalid',
    )
  })

  /** 验证必填属性透传并显示必填标记。 */
  it('required 透到原生属性并标星', () => {
    const wrapper = mountInShanghai({ label: '起始时间', required: true })
    expect(wrapper.find('input').attributes('required')).toBeDefined()
    expect(wrapper.find('.dt-field__required').exists()).toBe(true)
  })

  /** 验证禁用属性透传并添加禁用修饰类。 */
  it('disabled 时禁用且加修饰类', () => {
    const wrapper = mountInShanghai({ disabled: true })
    expect(wrapper.find('input').attributes('disabled')).toBe('')
    expect(wrapper.find('.dt-datetime').classes()).toContain(
      'dt-datetime--disabled',
    )
  })

  /** 验证各 size 属性映射到对应档位类名。 */
  it.each(['sm', 'md', 'lg'] as const)('size=%s 落到档位类上', (size) => {
    const wrapper = mountInShanghai({ size })
    expect(wrapper.find('.dt-datetime').classes()).toContain(
      `dt-datetime--${size}`,
    )
  })

  /** 验证 aria-label 与 name 等原生属性透传至输入框。 */
  it('aria-label / name 这类原生属性逐个透传', () => {
    const wrapper = mountInShanghai({
      'aria-label': '起始时间',
      name: 'started_at',
    })
    const input = wrapper.find('input')
    expect(input.attributes('aria-label')).toBe('起始时间')
    expect(input.attributes('name')).toBe('started_at')
  })
})

/** 点击打开日历选择浮层。 */
function openCalendar(): void {
  const trigger = [...document.querySelectorAll('button')].find(
    (node) => node.getAttribute('aria-label') === '选择日期时间',
  )
  if (trigger === undefined) throw new Error('找不到打开日历的按钮')
  trigger.click()
}

/**
 * 按可读标签查找日历面板中的日期按钮。
 * @param label 日期按钮的可访问名称
 */
function dayButton(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll('button')].find(
    (node) => node.getAttribute('aria-label') === label,
  )
  if (found === undefined) throw new Error(`日历里没有「${label}」`)
  return found
}

/** 验证日历浮层的展开、选日、边界裁剪与月份切换。 */
describe('DtDateTimeInput 日历浮层', () => {
  /** 验证日历面板按需展开并在初始状态下未挂载。 */
  it('点日历键才展开面板，展开前面板不在 DOM 里', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    expect(document.querySelector('[aria-label="选择日期"]')).toBeNull()
    openCalendar()
    await flushPromises()
    expect(document.querySelector('[aria-label="选择日期"]')).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证日期网格使用 group 角色。 */
  it('日格是 role=group：没有 row/gridcell 的 grid 是无效 ARIA', async () => {
    mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    const grid = document.querySelector('.dt-calendar__grid')
    expect(grid?.getAttribute('role')).toBe('group')
  })

  /** 验证打开日历时默认显示当前值所在月份。 */
  it('面板停在取值所在的那个月', async () => {
    mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    expect(document.body.textContent).toContain('2026 年 8 月')
  })

  /** 验证选择日期时保留原有时分并发出 UTC 值。 */
  it('点某一天 emit 的是 UTC，且保留原来的时分', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    dayButton('2026 年 8 月 20 日').click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-20T02:55:00.000Z'],
    ])
  })

  /** 验证无初始值时选择日期默认使用本地零点。 */
  it('还没有取值时点某一天从零点起算', async () => {
    const wrapper = mountInShanghai()
    openCalendar()
    await flushPromises()
    const title = document.querySelector('.dt-calendar__title')?.textContent
    const [year, month] = (title ?? '').split(' 年 ')
    dayButton(`${year} 年 ${month?.replace(' 月', '')} 月 15 日`).click()
    await flushPromises()
    const emitted = wrapper.emitted('update:modelValue')?.[0]?.[0]
    expect(emitted).toMatch(/T16:00:00\.000Z$/)
  })

  /** 验证选择日期后自动关闭日历浮层。 */
  it('选完就收起面板，不用再点一次别处', async () => {
    mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    dayButton('2026 年 8 月 20 日').click()
    await flushPromises()
    expect(document.querySelector('[aria-label="选择日期"]')).toBeNull()
  })

  /** 验证早于最小边界的日期按钮被禁用。 */
  it('整天都在下界之前的日子点不动', async () => {
    mountInShanghai({
      modelValue: '2026-08-12T02:55:00.000Z',
      min: '2026-08-12T00:00:00.000Z',
    })
    openCalendar()
    await flushPromises()
    expect(dayButton('2026 年 8 月 10 日').disabled).toBe(true)
    expect(dayButton('2026 年 8 月 20 日').disabled).toBe(false)
  })

  /** 验证选中时刻越界时夹紧至边界值后发出。 */
  it('选中的日子落在界外时夹回界内，而不是抛一个越界值出去', async () => {
    const wrapper = mountInShanghai({
      modelValue: '2026-08-20T02:55:00.000Z',
      max: '2026-08-20T00:00:00.000Z',
    })
    openCalendar()
    await flushPromises()
    dayButton('2026 年 8 月 20 日').click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-20T00:00:00.000Z'],
    ])
  })

  /** 验证切换月份仅更新日历视图而不发出值变更。 */
  it('翻月改的是面板，不动取值', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    const next = [...document.querySelectorAll('button')].find(
      (node) => node.getAttribute('aria-label') === '下个月',
    )
    next?.click()
    await flushPromises()
    expect(document.body.textContent).toContain('2026 年 9 月')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证禁用状态下无法展开日历浮层。 */
  it('禁用时日历键点不开', async () => {
    mountInShanghai({ disabled: true })
    openCalendar()
    await flushPromises()
    expect(document.querySelector('[aria-label="选择日期"]')).toBeNull()
  })
})

/**
 * 在日历面板的时间下拉中选择指定项。
 * @param field 时间选择器标签名
 * @param label 待选择的选项文本
 */
async function pickTime(field: string, label: string): Promise<void> {
  const trigger = [...document.querySelectorAll('[role="combobox"]')].find(
    (node) => node.getAttribute('aria-label') === field,
  )
  trigger?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
  const option = [...document.querySelectorAll('[role="option"]')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

/** 验证日历面板内小时与分钟选择器的更新与交互行为。 */
describe('DtDateTimeInput 面板里的时分', () => {
  /** 验证修改小时保留日期与分钟并发出 UTC 值。 */
  it('改小时保留原来的日期与分钟，emit 出去仍是 UTC', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    await pickTime('小时', '13')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-12T05:55:00.000Z'],
    ])
  })

  /** 验证修改分钟保留日期与小时并发出 UTC 值。 */
  it('改分钟同理', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    await pickTime('分钟', '05')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-12T02:05:00.000Z'],
    ])
  })

  /** 验证按下时间选项不会关闭日历浮层且点击后正确更新值。 */
  it('⚠ 指针选时分：按下选项不算点外面，抬起才选中，日历留着接着选', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    const hours = document.querySelector('[aria-label="小时"]')
    hours?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    const option = [...document.querySelectorAll('[role="option"]')].find(
      (node) => node.textContent?.trim() === '13',
    )
    if (option === undefined) throw new Error('找不到 13 点这一项')

    option.dispatchEvent(new Event('pointerdown', { bubbles: true }))
    await flushPromises()
    expect(document.querySelector('.dt-calendar')).not.toBeNull()

    option.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-12T05:55:00.000Z'],
    ])
    expect(document.querySelector('.dt-calendar')).not.toBeNull()
  })

  /** 验证修改小时后保持面板展开以便连续修改分钟。 */
  it('改完小时面板不收起，紧接着能改分钟', async () => {
    const wrapper = mountInShanghai({ modelValue: '2026-08-12T02:55:00.000Z' })
    openCalendar()
    await flushPromises()
    await pickTime('小时', '14')
    expect(document.querySelector('.dt-calendar')).not.toBeNull()
    await wrapper.setProps({ modelValue: '2026-08-12T06:55:00.000Z' })
    await pickTime('分钟', '35')
    expect(wrapper.emitted('update:modelValue')?.[1]).toEqual([
      '2026-08-12T06:35:00.000Z',
    ])
  })

  /** 验证未选择日期时修改时分默认以当月一日为基准日期。 */
  it('还没选过日子时改时分落在当月 1 号，而不是抛一个没有日期的值', async () => {
    const wrapper = mountInShanghai()
    openCalendar()
    await flushPromises()
    await pickTime('小时', '08')
    const emitted = wrapper.emitted('update:modelValue')?.[0]?.[0]
    expect(emitted).toMatch(/^\d{4}-\d{2}-01T00:00:00\.000Z$/)
  })

  /** 验证修改时分超出边界时夹紧至界限值。 */
  it('时分把取值顶到界外时同样夹回来', async () => {
    const wrapper = mountInShanghai({
      modelValue: '2026-08-12T02:55:00.000Z',
      max: '2026-08-12T04:00:00.000Z',
    })
    openCalendar()
    await flushPromises()
    await pickTime('小时', '23')
    expect(wrapper.emitted('update:modelValue')).toEqual([
      ['2026-08-12T04:00:00.000Z'],
    ])
  })
})

/** 验证尺寸档位向日历按钮图标与内部时间选择器的透传。 */
describe('DtDateTimeInput 档位透传', () => {
  /** 验证各尺寸档位对应正确的日历图标像素大小。 */
  it.each([
    ['sm', 14],
    ['md', 16],
    ['lg', 18],
  ] as const)('size=%s 时日历键里的图标是 %ipx', (size, px) => {
    mountInShanghai({ size })
    const icon = document.querySelector('.dt-datetime__picker svg')
    expect(icon?.getAttribute('width')).toBe(String(px))
  })

  /** 验证尺寸档位同步透传到浮层内部的时间下拉选择器。 */
  it('档位一路传到面板里的时分选择器上——只落到类名上等于没传', async () => {
    mountInShanghai({ size: 'sm' })
    openCalendar()
    await flushPromises()
    const hour = [...document.querySelectorAll('[role="combobox"]')].find(
      (node) => node.getAttribute('aria-label') === '小时',
    )
    expect(
      hour?.closest('.dt-select')?.classList.contains('dt-select--sm'),
    ).toBe(true)
  })
})
