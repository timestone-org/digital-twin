/**
 * @fileoverview 验证数据卡清单的绑定行名、行数计算与外观内容边界契约。
 */
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/data-card/manifest'

const SLOT = 'cellValues' // 数据卡数组绑定槽键

/**
 * 按一份格表问清单要行名。
 * @param cells 格表
 */
function labels(cells: unknown) {
  return manifest.bindingRowLabels?.({ cells }) ?? {}
}

/** 绑定行名称映射测试。 */
describe('行名', () => {
  /** 验证每格生成对应槽键与格名条目。 */
  it('每一格一条，名字就是格名', () => {
    expect(labels([{ label: '进水温度' }, { label: '回水温度' }])).toEqual({
      [`${SLOT}[0].value`]: { title: '进水温度', id: '' },
      [`${SLOT}[1].value`]: { title: '回水温度', id: '' },
    })
  })

  /** 验证未命名格使用行号作为默认名称。 */
  it('没配名称的格在面板上按行号称呼', () => {
    expect(labels([{}])[`${SLOT}[0].value`]?.title).toBe('第 1 格')
  })

  /** 验证联动标识同步写入行名元数据。 */
  it('联动值跟着格走，面板据此认得出是同一格', () => {
    expect(
      labels([{ label: '甲', emitValue: 'a' }])[`${SLOT}[0].value`]?.id,
    ).toBe('a')
  })

  /** 验证空或未定义格表返回空映射。 */
  it('一格都没有时给空表，不报错', () => {
    expect(labels(undefined)).toEqual({})
  })
})

/** 绑定行数声明测试。 */
describe('行数', () => {
  /** 验证绑定行数与配置格数保持一致。 */
  it('行数就是格数——面板据此不摆「新增一行」', () => {
    expect(manifest.bindingRowCounts?.({ cells: [{}, {}, {}] })).toEqual({
      [SLOT]: 3,
    })
  })

  /** 验证未配置格表时绑定行数为零。 */
  it('没配过格时是 0', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [SLOT]: 0 })
  })
})

/** 内容与外观边界声明测试。 */
describe('内容边界', () => {
  /** 验证外观套用排除的内容配置键集合。 */
  it('部件结构与规则判据不会被外观写入覆盖', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      'cells',
      'parts',
      'emptyText',
      'defaultGroup',
      'rules',
      'alarmOn',
    ])
  })
})
