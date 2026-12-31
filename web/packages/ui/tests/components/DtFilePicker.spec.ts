/** @fileoverview DtFilePicker 的触发器、文件选取复位与原生属性契约测试。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'

import DtFilePicker from '../../src/components/DtFilePicker/DtFilePicker.vue'

/**
 * 为文件输入元素挂载模拟文件列表。
 * @param input 目标文件输入元素
 * @param files 要设置的文件列表
 */
function attachFiles(input: HTMLInputElement, files: File[]): void {
  Object.defineProperty(input, 'files', { configurable: true, value: files })
}

/**
 * 创建测试用纯文本文件对象。
 * @param name 文件名称
 */
function textFile(name: string): File {
  return new File(['x'], name, { type: 'text/plain' })
}

/**
 * 挂载文件选择器组件。
 * @param props 组件属性
 */
function mountPicker(props: Record<string, never> | object = {}) {
  return mount(DtFilePicker, { props })
}

/** 验证文件选择器默认触发按钮与自定义插槽行为。 */
describe('DtFilePicker 触发器', () => {
  /** 验证默认按钮显示传入文案。 */
  it('缺省渲染一个按钮，文案取 label', () => {
    const wrapper = mountPicker({ label: '导入台账' })
    expect(wrapper.find('button').text()).toBe('导入台账')
  })

  /** 验证未传文案时默认显示选择文件。 */
  it('缺省文案是「选择文件」', () => {
    expect(mountPicker().find('button').text()).toBe('选择文件')
  })

  /** 验证点击按钮会触发隐藏文件输入框点击。 */
  it('点按钮会去点隐藏的原生 input', async () => {
    const wrapper = mountPicker()
    const click = vi.spyOn(
      wrapper.get<HTMLInputElement>('input[type="file"]').element,
      'click',
    )
    await wrapper.find('button').trigger('click')
    expect(click).toHaveBeenCalledOnce()
  })

  /** 验证禁用状态下点击默认按钮不会触发选取。 */
  it('disabled 时按钮点不动', async () => {
    const wrapper = mountPicker({ disabled: true })
    const click = vi.spyOn(
      wrapper.get<HTMLInputElement>('input[type="file"]').element,
      'click',
    )
    wrapper.find('button').element.dispatchEvent(new Event('click'))
    await nextTick()
    expect(click).not.toHaveBeenCalled()
  })

  /** 验证禁用状态下自定义触发器调用打开也不会触发选取。 */
  it('⚠ disabled 时自备触发器调 open() 同样打不开：按钮的禁用态管不到插槽', async () => {
    const wrapper = mount(DtFilePicker, {
      props: { disabled: true },
      slots: {
        default: `<template #default="{ open }">
          <a class="custom" href="#" @click.prevent="open">自备触发区</a>
        </template>`,
      },
    })
    const click = vi.spyOn(
      wrapper.get<HTMLInputElement>('input[type="file"]').element,
      'click',
    )
    await wrapper.find('.custom').trigger('click')
    expect(click).not.toHaveBeenCalled()
  })

  /** 验证默认插槽可接管触发器并通过 open 触发选取。 */
  it('默认插槽接管触发器，并拿到 open', async () => {
    const wrapper = mount(DtFilePicker, {
      slots: {
        default: `<template #default="{ open }">
          <a class="custom" href="#" @click.prevent="open">自备触发区</a>
        </template>`,
      },
    })
    expect(wrapper.find('button').exists()).toBe(false)
    const click = vi.spyOn(
      wrapper.get<HTMLInputElement>('input[type="file"]').element,
      'click',
    )
    await wrapper.find('.custom').trigger('click')
    expect(click).toHaveBeenCalledOnce()
  })

  /** 验证默认插槽可接收禁用状态。 */
  it('插槽同时拿到 disabled，供自备触发器自己置灰', () => {
    const wrapper = mount(DtFilePicker, {
      props: { disabled: true },
      slots: {
        default: `<template #default="{ disabled }">
          <span class="custom">{{ disabled }}</span>
        </template>`,
      },
    })
    expect(wrapper.find('.custom').text()).toBe('true')
  })
})

/** 验证文件选择事件抛出与输入值复位契约。 */
describe('DtFilePicker 选取', () => {
  /** 验证选中单个文件后抛出文件数组事件。 */
  it('选中文件后 emit 文件数组', async () => {
    const wrapper = mountPicker()
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    const file = textFile('a.csv')
    attachFiles(input.element, [file])
    await input.trigger('change')
    expect(wrapper.emitted('select')).toEqual([[[file]]])
  })

  /** 验证多选模式下一次抛出全部选中文件。 */
  it('多选时一次 emit 全部', async () => {
    const wrapper = mountPicker({ multiple: true })
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    const files = [textFile('a.csv'), textFile('b.csv')]
    attachFiles(input.element, files)
    await input.trigger('change')
    expect(wrapper.emitted('select')).toEqual([[files]])
  })

  /** 验证取消选择且列表为空时不抛出事件。 */
  it('取消选取（文件列表为空）不 emit', async () => {
    const wrapper = mountPicker()
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    attachFiles(input.element, [])
    await input.trigger('change')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证文件列表为空值时不抛出事件。 */
  it('files 为 null 时当成没选，不去读 length', async () => {
    const wrapper = mountPicker()
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    Object.defineProperty(input.element, 'files', {
      configurable: true,
      value: null,
    })
    await input.trigger('change')
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证触发选择事件前清空输入框值。 */
  it('⚠ emit 之前先清空 value：不清的话同一个文件选第二次不再触发 change', async () => {
    const wrapper = mountPicker()
    const input = wrapper.get<HTMLInputElement>('input[type="file"]')
    attachFiles(input.element, [textFile('a.csv')])
    await input.trigger('change')
    expect(input.element.value).toBe('')
  })
})

/** 验证原生文件输入属性透传与无障碍属性。 */
describe('DtFilePicker 原生属性', () => {
  /** 验证 accept 与 multiple 属性透传到原生输入。 */
  it('accept 与 multiple 透到原生 input', () => {
    const wrapper = mountPicker({ accept: '.csv,.xlsx', multiple: true })
    const input = wrapper.find('input[type="file"]')
    expect(input.attributes('accept')).toBe('.csv,.xlsx')
    expect(input.attributes('multiple')).toBe('')
  })

  /** 验证默认不开启多选属性。 */
  it('缺省不允许多选', () => {
    expect(
      mountPicker().find('input[type="file"]').attributes('multiple'),
    ).toBeUndefined()
  })

  /** 验证目录模式开启文件夹选择属性。 */
  it('目录模式启用原生文件夹选择，默认仍选择单个文件', () => {
    const selector = 'input[type="file"]'
    const input = mountPicker({ directory: true }).get(selector)
    expect(input.attributes('webkitdirectory')).toBeDefined()
    expect(input.attributes('multiple')).toBe('')
    expect(
      mountPicker().get(selector).attributes('webkitdirectory'),
    ).toBeUndefined()
  })

  /** 验证禁用状态同步禁用原生输入。 */
  it('disabled 时原生 input 一并禁用', () => {
    const wrapper = mountPicker({ disabled: true })
    expect(wrapper.find('input[type="file"]').attributes('disabled')).toBe('')
  })

  /** 验证原生输入退出 Tab 序并对读屏隐藏。 */
  it('⚠ 原生 input 退出 Tab 序并对读屏隐藏：可见的是按钮，它只是个开门器', () => {
    const input = mountPicker().find('input[type="file"]')
    expect(input.attributes('tabindex')).toBe('-1')
    expect(input.attributes('aria-hidden')).toBe('true')
  })
})
