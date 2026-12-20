/** @fileoverview 采集点位表在不同视口档位与权限下的列配置单元测试。 */
import { describe, expect, it } from 'vitest'

import { nodeTableColumns } from '@/pages/Collect/scripts/nodeTableColumns'

/** 默认宽度档位的列配置测试。 */
describe('列配置', () => {
  /** 验证默认列配置中仅寻址串列不固定宽度。 */
  it('⚠ 只有寻址串一列不写宽度：多一列不写，它就要跟人对半分', () => {
    for (const canManage of [true, false]) {
      const flexible = nodeTableColumns(canManage)
        .filter((column) => column.width === undefined)
        .map((column) => column.key)

      expect(flexible).toEqual(['address'])
    }
  })

  /** 验证选择列仅在具备管理权限时展示。 */
  it('选择列只在有改点位权限时出现', () => {
    expect(nodeTableColumns(true).map((one) => one.key)).toContain('select')
    expect(nodeTableColumns(false).map((one) => one.key)).not.toContain(
      'select',
    )
  })

  /** 验证固定列宽总和为寻址串列预留充足最小宽度。 */
  it('⚠ 固定列宽之和要给寻址串留出余量，否则它会被挤没', () => {
    const fixedRem = nodeTableColumns(true)
      .map((column) => column.width)
      .filter((width): width is string => width !== undefined)
      .reduce((total, width) => total + Number.parseFloat(width), 0)

    expect(83 - fixedRem).toBeGreaterThanOrEqual(20)
  })
})

/** 验证窄屏档位保留核心读数与操作列。 */
it('窄表保留读数和操作，长地址与编码在点位详情中查看', () => {
  expect(nodeTableColumns(true, 'narrow').map((x) => x.key)).toEqual([
    'select',
    'name',
    'value',
    'archive',
    'actions',
  ])
  expect(nodeTableColumns(false, 'narrow').map((x) => x.key)).toEqual([
    'name',
    'value',
    'archive',
    'actions',
  ])
})

/** 验证中等宽度档位包含编码、寻址串且固定列宽不超限。 */
it('中等宽度仍能识别编码与寻址串，单位随读数呈现', () => {
  const columns = nodeTableColumns(true, 'medium')
  expect(columns.map((col) => col.key)).toEqual([
    'select',
    'name',
    'code',
    'value',
    'archive',
    'address',
    'actions',
  ])
  expect(
    columns.reduce((n, col) => n + Number.parseFloat(col.width ?? '0'), 0),
  ).toBeLessThanOrEqual(50)
})
