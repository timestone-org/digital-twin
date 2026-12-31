/** @fileoverview 配置预览测试，验证部件、视点与信息牌预览范围及原配置不被修改。 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { expect, it } from 'vitest'
import { configPreviewOf } from '@/pages/TwinEditor/scripts/configPreview'
/** 验证部件预览仅包含目标部件节点且不修改原配置。 */
it('部件预览只包含选中部件的节点，并保持原配置', () => {
  const config = normalizeTwinConfig({
    parts: [
      { id: 'a', name: '水泵', nodes: ['pump'] },
      { id: 'b', nodes: ['wall'] },
    ],
  })
  const before = JSON.stringify(config)
  const preview = configPreviewOf(config, { kind: 'parts', id: 'a' }, null)
  expect(preview.nodes).toEqual(['pump'])
  expect(preview.title).toBe('部件预览 · 水泵')
  expect(preview.config.parts.map((part) => part.id)).toEqual(['a'])
  expect(JSON.stringify(config)).toBe(before)
})
/** 验证视点预览采用选中视点的位置、目标与视野。 */
it('视点预览使用被选中机位及视野', () => {
  const config = normalizeTwinConfig({
    cameras: [
      {
        id: 'a',
        name: '机房',
        position: [1, 2, 3],
        target: [4, 5, 6],
        fov: 60,
      },
    ],
  })
  const preview = configPreviewOf(config, { kind: 'cameras', id: 'a' }, null)
  expect(preview.view).toEqual({
    position: [1, 2, 3],
    target: [4, 5, 6],
    fov: 60,
  })
  expect(preview.nodes).toBeUndefined()
})
/** 验证信息牌预览仅保留目标信息牌及其关联锚点。 */
it('信息牌预览只保留当前牌，并保留其锚点关联', () => {
  const config = normalizeTwinConfig({
    anchors: [{ id: 'anchor', position: [5, 6, 7] }],
    panels: [
      { id: 'a', name: '温度牌', anchorId: 'anchor', fields: [{ key: 't' }] },
      { id: 'b' },
    ],
  })
  const preview = configPreviewOf(config, { kind: 'panels', id: 'a' }, null)
  expect(preview.title).toBe('信息牌预览 · 温度牌')
  expect(preview.config.panels.map((item) => item.id)).toEqual(['a'])
  expect(preview.config.anchors.map((item) => item.id)).toContain('anchor')
})
