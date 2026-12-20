/** @fileoverview 全部卡片外观字段通过实际控件输入后应写回各自的键。 */
import { CHROME_KEYS } from '@dt/contracts'
import { mount, type DOMWrapper } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import CardStyleFields from '@/components/chrome/CardStyleFields.vue'
import {
  CARD_FIELD_GROUPS,
  CARD_COMMON_FIELDS,
  type CardField,
} from '@/features/dashboard/cardStyleFields'

/** 单个外观字段的 DOM 查询宿主类型。 */
type FieldHost = Pick<DOMWrapper<Element>, 'get'>

/**
 * 在枚举字段下拉框中选择首个非空选项并返回其值。
 * @param host 字段控件宿主容器
 * @param field 字段配置描述
 */
async function pickOption(host: FieldHost, field: CardField): Promise<string> {
  const choice = field.options?.find((option) => option.value !== '')
  if (!choice) throw new Error(`没有选项 ${field.key}`)
  await host.get('[role="combobox"]').trigger('click')
  const item = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((option) => option.textContent?.trim() === choice.label)
  if (!item) throw new Error(`没有找到选项 ${choice.label}`)
  item.click()
  return choice.value
}

/**
 * 根据字段类型执行一次控件输入并返回预期写入值。
 * @param host 字段控件宿主容器
 * @param field 字段配置描述
 */
async function enterValue(host: FieldHost, field: CardField): Promise<unknown> {
  switch (field.kind) {
    case 'bool':
      await host.get('[role="switch"]').trigger('click')
      return field.defaultOn !== true
    case 'enum':
      return pickOption(host, field)
    case 'num': {
      const value = field.range?.min ?? 1
      await host.get('[role="spinbutton"]').setValue(String(value))
      return value
    }
    case 'color':
      await host.get('.dt-input__el').setValue('var(--accent-primary)')
      return 'var(--accent-primary)'
    case 'pad3':
      await host.get('[role="spinbutton"]').setValue('16')
      return [16, 12, 6]
  }
}

/** 全部外观字段完整往返写回契约。 */
describe('卡片外观字段在分组之间完整往返', () => {
  /** 验证逐项操作所有字段均正确写回且保留相邻字段。 */
  it('逐一操作所有输入框，正确写入显式值，并保留相邻字段', async () => {
    const panel = mount(CardStyleFields, {
      props: { modelValue: {} },
      attachTo: document.body,
    })
    try {
      for (const head of panel.findAll(
        '[aria-expanded="false"].card-style__group',
      ))
        await head.trigger('click')
      const hosts = panel.findAll('[data-card-field]')
      expect(
        hosts.map((host) => host.attributes('data-card-field')).sort(),
      ).toEqual(CHROME_KEYS.map((field) => field.key).sort())
      const fields = [
        ...CARD_COMMON_FIELDS,
        ...CARD_FIELD_GROUPS.flatMap((group) => group.fields),
      ]
      const entered: Record<string, unknown> = {}
      for (const field of fields) {
        const host = panel.get(`[data-card-field="${field.key}"]`)
        entered[field.key] = await enterValue(host, field)
        expect(
          panel.emitted('update:modelValue')?.at(-1)?.[0],
          field.key,
        ).toEqual(entered)
        await panel.setProps({ modelValue: { ...entered } })
      }
    } finally {
      panel.unmount()
    }
  })
})
