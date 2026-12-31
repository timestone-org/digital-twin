/**
 * @fileoverview 编辑态临时显隐测试，验证编辑显隐与持久化初始可见配置相互独立。
 */
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import {
  toggleEditorVisibility,
  withEditorVisibility,
} from '@/pages/TwinEditor/scripts/editorVisibility'

/** 验证编辑态显隐切换与配置叠加行为。 */
describe('编辑态显隐', () => {
  /** 验证无临时隐藏项时编辑态全部显示且不影响原配置。 */
  it('进入编辑器时全部显示，不受初始可见影响', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'pump', visibility: { visible: false } }],
      anchors: [{ id: 'temperature', visibility: { visible: false } }],
    })

    const editing = withEditorVisibility(config, new Set())

    expect(editing.parts[0]?.visibility.visible).toBe(true)
    expect(editing.anchors[0]?.visibility.visible).toBe(true)
    expect(config.parts[0]?.visibility.visible).toBe(false)
    expect(config.anchors[0]?.visibility.visible).toBe(false)
  })

  /** 验证切换目标显隐仅改变编辑态且不修改持久化的初始可见值。 */
  it('点左栏眼睛只隐藏目标，不改持久化的初始可见', () => {
    const config = normalizeTwinConfig({
      parts: [{ id: 'pump', visibility: { visible: true } }],
      anchors: [{ id: 'temperature', visibility: { visible: false } }],
    })
    const hidden = toggleEditorVisibility(new Set(), {
      kind: 'parts',
      id: 'pump',
    })

    const editing = withEditorVisibility(config, hidden)

    expect(editing.parts[0]?.visibility.visible).toBe(false)
    expect(editing.anchors[0]?.visibility.visible).toBe(true)
    expect(config.parts[0]?.visibility.visible).toBe(true)
    expect(config.anchors[0]?.visibility.visible).toBe(false)
  })

  /** 验证再次切换同一目标可恢复编辑态显示。 */
  it('再点一次恢复编辑态显示', () => {
    const target = { kind: 'parts', id: 'pump' } as const
    const hidden = toggleEditorVisibility(
      toggleEditorVisibility(new Set(), target),
      target,
    )

    expect(hidden.size).toBe(0)
  })
})
