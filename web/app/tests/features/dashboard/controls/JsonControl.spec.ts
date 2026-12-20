/**
 * @fileoverview 验证 JSON 配置控件的值回显、连续编辑上抛与非法输入报错行为。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { ConfigField } from '@dt/contracts'
import { DtNotice } from '@dt/ui'

import JsonControl from '@/features/dashboard/controls/JsonControl.vue'

const FIELD: ConfigField = { key: 'raw', label: '原始配置', type: 'json' } // 测试用 JSON 字段定义

/**
 * 挂载 JSON 配置控件。
 * @param value 控件初始值
 */
function mountJson(value: unknown) {
  return mount(JsonControl, { props: { field: FIELD, value } })
}

/**
 * 读取控件最后一次抛出的 update 事件参数。
 * @param wrapper 已挂载的控件包装器
 */
function lastUpdate(wrapper: ReturnType<typeof mountJson>): unknown[] {
  const events = wrapper.emitted('update') ?? []
  return events.at(-1) ?? []
}

/** 验证现有值回显与外部值同步行为。 */
describe('显示现值', () => {
  /** 验证对象值按缩进 JSON 序列化到文本域。 */
  it('当前值序列化进文本域', () => {
    const wrapper = mountJson({ a: [1, 2] })
    const el = wrapper.find('textarea').element

    expect(el.value).toBe(JSON.stringify({ a: [1, 2] }, null, 2))
  })

  /** 验证未配置值渲染为空文本域。 */
  it('没配过时是空文本域，不是字面量 undefined', () => {
    const wrapper = mountJson(undefined)

    expect(wrapper.find('textarea').element.value).toBe('')
  })

  /** 验证外部值变更时同步更新文本域内容。 */
  it('外部改了值（撤销、换选中节点）就把草稿换回来', async () => {
    const wrapper = mountJson({ a: 1 })

    await wrapper.setProps({ field: FIELD, value: { b: 2 } })

    expect(wrapper.find('textarea').element.value).toContain('"b"')
  })
})

/** 验证合法输入与清空输入的事件上抛行为。 */
describe('编辑上抛', () => {
  /** 验证合法 JSON 以合并撤销模式抛出解析结果。 */
  it('合法 JSON 抛解析后的值，按连续输入并进撤销栈', async () => {
    const wrapper = mountJson({})

    await wrapper.find('textarea').setValue('{ "n": 3 }')

    expect(lastUpdate(wrapper)).toStrictEqual([{ n: 3 }, true])
  })

  /** 验证值回流后保留用户输入的合法原文格式。 */
  it('自己敲出来的合法文本在值回流后原样保留，不被重排', async () => {
    const wrapper = mountJson({})

    await wrapper.find('textarea').setValue('{"a":1}')
    await wrapper.setProps({ field: FIELD, value: { a: 1 } })

    expect(wrapper.find('textarea').element.value).toBe('{"a":1}')
  })

  /** 验证仅含空白的输入会清空该项配置。 */
  it('清空即取消这一项的配置', async () => {
    const wrapper = mountJson({ a: 1 })

    await wrapper.find('textarea').setValue('   ')

    expect(lastUpdate(wrapper)).toStrictEqual([undefined, true])
  })
})

/** 验证非法 JSON 输入的错误提示与恢复行为。 */
describe('解析失败', () => {
  /** 验证非法 JSON 不触发写回并展示错误文案。 */
  it('解不出来时不写回，只挂一条错误', async () => {
    const wrapper = mountJson({ a: 1 })

    await wrapper.find('textarea').setValue('{ 坏掉的 json')

    expect(wrapper.emitted('update')).toBeUndefined()
    expect(wrapper.text()).toContain('JSON 格式无效')
  })

  /** 验证解析错误提示使用危险状态样式。 */
  it('错误画成红态，不混在普通提示里', async () => {
    const wrapper = mountJson({ a: 1 })

    await wrapper.find('textarea').setValue('[')

    expect(wrapper.findComponent(DtNotice).props('intent')).toBe('danger')
  })

  /** 验证修正为合法 JSON 后恢复写回并清除提示。 */
  it('改回合法之后照常写回去', async () => {
    const wrapper = mountJson({ a: 1 })

    await wrapper.find('textarea').setValue('[')
    await wrapper.find('textarea').setValue('[1]')

    expect(lastUpdate(wrapper)).toStrictEqual([[1], true])
    expect(wrapper.findComponent(DtNotice).exists()).toBe(false)
  })

  /** 验证非法草稿状态下外部值变更会同步草稿并清除错误。 */
  it('文本域为非法 JSON 时，外部值变更仍同步草稿并清除解析错误', async () => {
    const wrapper = mountJson({ a: 1 })

    await wrapper.find('textarea').setValue('{ broken')
    expect(wrapper.findComponent(DtNotice).exists()).toBe(true)

    await wrapper.setProps({ field: FIELD, value: { restored: 2 } })

    expect(wrapper.find('textarea').element.value).toBe(
      JSON.stringify({ restored: 2 }, null, 2),
    )
    expect(wrapper.findComponent(DtNotice).exists()).toBe(false)
  })
})
