/** @fileoverview 校验配置对象按路径不可变读取与写入的边界行为。 */
import { describe, expect, it } from 'vitest'

import { readConfigAt, writeConfigAt } from '@/features/dashboard/configPath'

/** 按路径读取配置测试。 */
describe('按路径读', () => {
  /** 验证支持读取嵌套对象与数组中的目标值。 */
  it('读得到嵌套对象与数组里的值', () => {
    const config = { box: { rows: [{ label: '一' }, { label: '二' }] } }

    expect(readConfigAt(config, ['box', 'rows', 1, 'label'])).toBe('二')
  })

  /** 验证路径任意层级缺失或类型不匹配时返回 undefined。 */
  it('路上任何一层缺席都给 undefined', () => {
    expect(readConfigAt({}, ['box', 'pad'])).toBeUndefined()
    expect(readConfigAt({ box: 7 }, ['box', 'pad'])).toBeUndefined()
    expect(readConfigAt({ rows: {} }, ['rows', 0])).toBeUndefined()
  })

  /** 验证空路径直接返回原配置对象。 */
  it('空路径读出整份配置', () => {
    const config = { a: 1 }

    expect(readConfigAt(config, [])).toBe(config)
  })
})

/** 按路径写入配置测试。 */
describe('按路径写', () => {
  /** 验证写入返回新对象且不修改原始配置。 */
  it('沿路径逐层复制，原对象一字未动', () => {
    const config = { box: { pad: 4, gap: 2 } }
    const next = writeConfigAt(config, ['box', 'pad'], 12)

    expect(next).toEqual({ box: { pad: 12, gap: 2 } })
    expect(config).toEqual({ box: { pad: 4, gap: 2 } })
    expect(next).not.toBe(config)
  })

  /** 验证路径中间层类型不符时替换为新容器并完成写入。 */
  it('中间层类型不对时换成新容器，而不是放弃这次写入', () => {
    expect(writeConfigAt({ box: 'oops' }, ['box', 'pad'], 3)).toEqual({
      box: { pad: 3 },
    })
  })

  /** 验证数字路径段会写入或新建数组容器。 */
  it('数字段落写进数组，数组不存在就新建', () => {
    expect(writeConfigAt({}, ['rows', 0, 'label'], '一')).toEqual({
      rows: [{ label: '一' }],
    })
  })

  /** 验证空路径写入对象时整体替换，写入非对象时保持原样。 */
  it('空路径写一个对象即整体替换，写非对象则保持原样', () => {
    const config = { a: 1 }

    expect(writeConfigAt(config, [], { b: 2 })).toEqual({ b: 2 })
    expect(writeConfigAt(config, [], 7)).toBe(config)
  })
})
