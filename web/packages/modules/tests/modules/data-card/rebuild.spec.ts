/**
 * @fileoverview 验证可组合卡片配置键与实际渲染契约。
 */
import type { ConfigField } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { __resetCardParts } from '../../../src/cardParts/registry'
import Component from '../../../src/modules/data-card/Component.vue'
import manifest from '../../../src/modules/data-card/manifest'
import { registerBuiltinCardParts } from '../../../src/modules/data-card/parts'
import CARDS from './newcards.fixture.json'

/** 卡片配置字典。 */
type Bag = Record<string, unknown>

const CONFIGS = Object.values(CARDS.configs) as Bag[] // 夹具中的卡片配置列表

/**
 * 读取清单中指定数组字段的子项字段键集合。
 * @param key 数组字段键名
 */
function itemKeys(key: string): Set<string> {
  const field = manifest.configSchema.find((one) => one.key === key)
  return new Set((field?.itemSchema ?? []).map((one: ConfigField) => one.key))
}

const ENUM_OPTIONS = new Map<string, Set<string>>() // 枚举字段到合法取值集合的映射
for (const field of [
  ...manifest.configSchema,
  ...(manifest.configSchema.find((one) => one.key === 'parts')?.itemSchema ??
    []),
]) {
  if (field.type !== 'enum' || field.options === undefined) continue
  ENUM_OPTIONS.set(
    field.key,
    new Set(field.options.map((one) => String(one.value))),
  )
}

/**
 * 收集配置对象中超出允许集合的枚举取值。
 * @param bag 待校验的配置对象
 */
function strayEnums(bag: Bag): string[] {
  return Object.entries(bag).flatMap(([key, value]) => {
    const allowed = ENUM_OPTIONS.get(key)
    return allowed !== undefined && !allowed.has(String(value))
      ? [`${key}=${String(value)}`]
      : []
  })
}

const CARD_KEYS = new Set(manifest.configSchema.map((one) => one.key)) // 卡片级合法字段键
const CELL_KEYS = itemKeys('cells') // 单元格级合法字段键
const PART_KEYS = itemKeys('parts') // 部件级合法字段键

beforeEach(registerBuiltinCardParts)
afterEach(__resetCardParts)

/** 校验三张卡片配置均落在清单定义范围内。 */
describe('三张卡的配置都落在清单里', () => {
  /** 校验夹具中包含三张卡片配置。 */
  it('扫得出三张来，别让下面几条对着空表报绿', () => {
    expect(CONFIGS).toHaveLength(3)
  })

  /** 校验卡片级字段键均已声明。 */
  it('卡片级的键都在清单里', () => {
    const stray = CONFIGS.flatMap((cfg) =>
      Object.keys(cfg).filter((key) => !CARD_KEYS.has(key)),
    )

    expect([...new Set(stray)]).toEqual([])
  })

  /** 校验单元格字段键均已声明。 */
  it('格上的键都在清单里', () => {
    const stray = CONFIGS.flatMap((cfg) =>
      (cfg.cells as Bag[]).flatMap((cell) =>
        Object.keys(cell).filter((key) => !CELL_KEYS.has(key)),
      ),
    )

    expect([...new Set(stray)]).toEqual([])
  })

  /** 校验部件字段键均已声明。 */
  it('部件上的键都在清单里', () => {
    const stray = CONFIGS.flatMap((cfg) =>
      (cfg.parts as Bag[]).flatMap((part) =>
        Object.keys(part).filter((key) => !PART_KEYS.has(key)),
      ),
    )

    expect([...new Set(stray)]).toEqual([])
  })

  /** 校验枚举取值均位于合法选项名单中。 */
  it('枚举取值都在各自的选项名单里', () => {
    const stray = CONFIGS.flatMap((cfg) => [
      ...strayEnums(cfg),
      ...(cfg.parts as Bag[]).flatMap(strayEnums),
    ])

    expect(stray).toEqual([])
  })
})

/** 校验三张卡片的渲染结构与槽位绑定。 */
describe('三张卡都渲染得出来', () => {
  /**
   * 按卡片绑定结构生成测试读数。
   * @param cfg 卡片配置
   */
  function values(cfg: Bag) {
    const slots = new Set(
      (cfg.parts as Bag[]).flatMap((part) =>
        typeof part['meter-slot'] === 'string'
          ? [part['meter-slot']]
          : typeof part['extra-slot'] === 'string'
            ? [part['extra-slot']]
            : [],
      ),
    )
    slots.add('value')
    return {
      cellValues: (cfg.cells as Bag[]).map((_cell, at) =>
        Object.fromEntries([...slots].map((key) => [key, 10 + at])),
      ),
    }
  }

  /** 校验每张卡片都能渲染出预期单元格与主值部件。 */
  it.each(CONFIGS.map((cfg) => [String(cfg.title), cfg] as const))(
    '%s 摆得出每一格与每一件',
    async (_title, cfg) => {
      const wrapper = mount(Component, {
        props: { config: cfg, values: values(cfg) },
      })
      await vi.dynamicImportSettled()
      await flushPromises()

      const shown =
        cfg.grouping === 'tabs'
          ? (cfg.cells as Bag[]).filter(
              (cell) => cell.group === (cfg.cells as Bag[])[0]?.group,
            ).length
          : (cfg.cells as Bag[]).length
      expect(wrapper.findAll('.dc-cell')).toHaveLength(shown)
      expect(wrapper.find('.dc-value').exists()).toBe(true)
    },
  )

  /**
   * 按标题查找对应的卡片配置。
   * @param title 卡片标题
   */
  function cardOf(title: string): Bag {
    const found = CONFIGS.find((one) => one.title === title)
    if (found === undefined) throw new Error(`配置件里没有「${title}」`)
    return found
  }

  /** 校验末端负荷卡片渲染三个页签及全量计数。 */
  it('末端负荷有三个页签，计数是全量', async () => {
    const cfg = cardOf('末端负荷')
    const wrapper = mount(Component, {
      props: { config: cfg, values: values(cfg) },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.findAll('.dc-tabs__one').map((one) => one.text())).toEqual([
      '洗浴 3',
      '空调 3',
      '采暖 6',
    ])
  })

  /** 校验能源源卡片每格渲染全部附加字段。 */
  it('能源源逐格摆得出三个附加字段', async () => {
    const cfg = cardOf('能源源')
    const wrapper = mount(Component, {
      props: { config: cfg, values: values(cfg) },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.findAll('.dc-cell')).toHaveLength(8)
    expect(wrapper.findAll('.dc-extra')).toHaveLength(8 * 4)
  })

  /** 校验储能容器卡片每格渲染两条独立进度条。 */
  it('储能容器逐格两条进度条，各读各的槽', async () => {
    const cfg = cardOf('储能容器')
    const wrapper = mount(Component, {
      props: { config: cfg, values: values(cfg) },
    })
    await vi.dynamicImportSettled()
    await flushPromises()

    expect(wrapper.findAll('.dc-meter')).toHaveLength(9 * 2)
  })
})
