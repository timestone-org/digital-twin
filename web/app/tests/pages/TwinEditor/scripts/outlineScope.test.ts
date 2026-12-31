/** @fileoverview 大纲范围筛选测试，验证按类别与未绑定状态筛选时保留原始行号。 */
import { createBinding } from '@/features/dashboard/editorDoc'
import { normalizeTwinConfig } from '@dt/twin-config'
import { expect, it } from 'vitest'
import {
  buildTwinOutline,
  TWIN_SCENE_ENTRIES,
} from '@/pages/TwinEditor/scripts/outlineNodes'
import { filterTwinOutline } from '@/pages/TwinEditor/scripts/outlineFilter'
import { scopeOutline } from '@/pages/TwinEditor/scripts/outlineScope'
/** 验证筛选未绑定信息牌时保留原始文档行号并隐藏场景区。 */
it('只显示缺少绑定的信息牌，仍保留原始行号', () => {
  const config = normalizeTwinConfig({
    panels: [
      { id: 'a', fields: [{ key: 't' }] },
      { id: 'b', fields: [{ key: 't' }] },
    ],
  })
  const view = filterTwinOutline(
    buildTwinOutline(config, new Set()),
    TWIN_SCENE_ENTRIES,
    '',
  )
  const result = scopeOutline(
    view,
    config,
    [
      {
        ...createBinding('n', 'panelValues[0].value'),
        sourceKind: 'opcua',
        nodeKey: 'source:A',
      },
    ],
    'panels',
    'unbound',
  )
  expect(
    result.sections.flatMap((section) =>
      section.rows.map((row) => [row.row.id, row.row.index]),
    ),
  ).toEqual([['b', 2]])
  expect(result.scene).toEqual([])
})
