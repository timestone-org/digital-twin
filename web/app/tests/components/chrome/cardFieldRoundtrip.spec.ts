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

type FieldHost = Pick<DOMWrapper<Element>, 'get'>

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

describe('卡片外观字段在分组之间完整往返', () => {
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
