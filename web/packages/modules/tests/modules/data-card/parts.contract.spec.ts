/**
 * @fileoverview 验证数据卡内置部件的完整性、字段并集一致性、子槽声明与注册表登记契约。
 */
import { isIconName } from '@dt/ui'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import {
  danglingPartConditions,
  duplicateFieldKeys,
  fieldsWithoutKindCondition,
  incompleteParts,
  strayPartSlots,
} from '../../../src/testing/cardPartsAudit'
import { CARD_PART_KIND_KEY, partFieldKey } from '../../../src/cardParts/define'
import {
  __resetCardParts,
  missingCardParts,
} from '../../../src/cardParts/registry'
import { CARD_SLOT_KEYS } from '../../../src/cardParts/types'
import manifest from '../../../src/modules/data-card/manifest'
import {
  BUILTIN_CARD_PARTS,
  registerBuiltinCardParts,
} from '../../../src/modules/data-card/parts'

/** 部件表那个数组字段的行字段，也就是并集之后的样子。 */
function itemSchema() {
  return (
    manifest.configSchema.find(
      (field) =>
        field.type === 'array' &&
        field.itemSchema !== undefined &&
        field.key === 'parts',
    )?.itemSchema ?? []
  )
}

beforeAll(registerBuiltinCardParts)
afterEach(registerBuiltinCardParts)

/** 内置部件基础元数据完整性测试。 */
describe('内置部件本身', () => {
  /** 验证内置部件集合非空。 */
  it('扫描本身没有空转——真有部件可查', () => {
    expect(BUILTIN_CARD_PARTS.length).toBeGreaterThan(0)
  })

  /** 验证所有内置部件均具备完整必填元数据。 */
  it('必填项都齐：缺 icon 菜单里没图标，缺 hint 用户与模型都猜不出用途', () => {
    expect(incompleteParts(BUILTIN_CARD_PARTS)).toEqual([])
  })

  /** 验证所有部件图标名均为已注册图标。 */
  it('图标名都在 DtIcon 注册表里', () => {
    const stray = BUILTIN_CARD_PARTS.filter(
      (part) => !isIconName(part.icon),
    ).map((part) => `${part.kind}.${part.icon}`)

    expect(stray).toEqual([])
  })

  /** 验证内置部件类型标识互不重复。 */
  it('档名互不相撞', () => {
    const kinds = BUILTIN_CARD_PARTS.map((part) => part.kind)

    expect(new Set(kinds).size).toBe(kinds.length)
  })
})

/** 部件字段并集与显隐条件一致性测试。 */
describe('字段并集', () => {
  /** 验证进度条读数槽字段仅在手动选源模式显示。 */
  it('进度条自动选源时由绑定决定读数槽，手动三档才可选择', () => {
    const slot = itemSchema().find(
      (field) => field.key === partFieldKey('meter', 'slot'),
    )
    expect(slot?.when).toEqual({
      key: partFieldKey('meter', 'source'),
      in: ['ratio', 'range', 'share'],
    })
  })

  /** 验证字段前缀化后不存在重名键。 */
  it('前缀化后没有重名的键', () => {
    expect(duplicateFieldKeys(BUILTIN_CARD_PARTS)).toEqual([])
  })

  /** 验证所有字段条件均引用已存在的字段键。 */
  it('每条 when 都指向并集里真存在的键', () => {
    const outer = itemSchema()
      .map((field) => field.key)
      .filter(
        (key) =>
          !BUILTIN_CARD_PARTS.some((part) =>
            part.fields.some((field) => field.key === key),
          ),
      )

    expect(danglingPartConditions(BUILTIN_CARD_PARTS, outer)).toEqual([])
  })

  /** 验证所有部件字段均直接或间接关联部件类型条件。 */
  it('每个字段都挂得到 kind 条件——直接挂或沿 when 链上溯挂到', () => {
    const loose = BUILTIN_CARD_PARTS.flatMap((part) =>
      fieldsWithoutKindCondition(part).map((key) => `${part.kind}.${key}`),
    )

    expect(loose).toEqual([])
  })

  /** 验证部件字段并集已完整合入清单配置结构。 */
  it('并集真的进了清单：行字段里既有档位下拉，也有各档自己的键', () => {
    const keys = itemSchema().map((field) => field.key)

    expect(keys).toContain(CARD_PART_KIND_KEY)
    for (const part of BUILTIN_CARD_PARTS) {
      for (const field of part.fields) expect(keys).toContain(field.key)
    }
  })

  /** 验证部件类型下拉选项与内置部件清单完全一致。 */
  it('档位下拉的选项与内置清单逐字相等', () => {
    const kind = itemSchema().find((field) => field.key === CARD_PART_KIND_KEY)

    expect(kind?.options?.map((one) => one.value)).toEqual(
      BUILTIN_CARD_PARTS.map((part) => part.kind),
    )
  })
})

/** 部件子槽声明一致性测试。 */
describe('子槽声明', () => {
  /** 验证部件声明的子槽均位于模块合法子槽集合内。 */
  it('声明的子槽都在模块真有的那几个里', () => {
    expect(strayPartSlots(BUILTIN_CARD_PARTS, CARD_SLOT_KEYS)).toEqual([])
  })

  /** 验证清单数组绑定子槽键与部件词汇表一致。 */
  it('模块的 arrayFields 与部件词汇表逐字相同', () => {
    const slot = manifest.bindings.find((one) => one.isArray === true)

    expect(slot?.arrayFields?.map((one) => one.key)).toEqual([
      ...CARD_SLOT_KEYS,
    ])
  })
})

/** 内置部件注册表登记测试。 */
describe('登记', () => {
  /** 验证所有内置部件均已注册。 */
  it('内置的都登记进了分发表——漏一个，卡片上那一件画成占位', () => {
    expect(
      missingCardParts(BUILTIN_CARD_PARTS.map((part) => part.kind)),
    ).toEqual([])
  })

  /** 验证清空注册表后能正确检测缺失部件。 */
  it('清空之后确实查不到，说明上面那条不是恒真', () => {
    __resetCardParts()

    expect(
      missingCardParts(BUILTIN_CARD_PARTS.map((part) => part.kind)),
    ).toEqual(BUILTIN_CARD_PARTS.map((part) => part.kind))
  })
})
