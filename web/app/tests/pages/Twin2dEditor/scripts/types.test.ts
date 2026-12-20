/** @fileoverview 2D 孪生编辑器实体显示名映射契约的单元测试。 */
import { describe, expect, it } from 'vitest'

import { TWIN_2D_ENTITY_LABELS } from '@/pages/Twin2dEditor/scripts/types'

/** 验证实体显示名映射与配置字段名一致且非空。 */
describe('实体显示名', () => {
  /** 验证五类实体字段键顺序与定义齐全。 */
  it('五类实体各有一个名字', () => {
    expect(Object.keys(TWIN_2D_ENTITY_LABELS)).toEqual([
      'nodes',
      'edges',
      'marks',
      'styles',
      'edgeStyles',
    ])
  })

  /** 验证每个实体类别的显示名均非空。 */
  it('名字都不为空，否则大纲上会出现一段没有标题的分组', () => {
    for (const label of Object.values(TWIN_2D_ENTITY_LABELS)) {
      expect(label.length).toBeGreaterThan(0)
    }
  })
})
