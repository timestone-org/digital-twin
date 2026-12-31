/** @fileoverview 层级图工作栏选项构建与类型守卫纯逻辑测试。 */
import { describe, expect, it } from 'vitest'
import {
  HIERARCHY_EXPORT_FORMATS,
  buildAlignOptions,
  buildCompactEditOptions,
  buildDesktopToolItems,
  isAlignment,
  isExportFormat,
} from '../../../../src/pages/Tools/Hierarchy/scripts/toolbarOptions'

/** 验证对齐与导出格式类型守卫。 */
describe('工作栏类型守卫', () => {
  /** 验证合法与非法对齐方式判断准确。 */
  it('识别合法对齐方式并拒绝未知取值', () => {
    expect(isAlignment('left')).toBe(true)
    expect(isAlignment('horizontal')).toBe(true)
    expect(isAlignment('vertical')).toBe(true)
    expect(isAlignment('diagonal')).toBe(false)
  })

  /** 验证合法与非法导出格式判断准确。 */
  it('识别合法导出格式并拒绝未知取值', () => {
    for (const item of HIERARCHY_EXPORT_FORMATS) {
      expect(isExportFormat(item.value)).toBe(true)
    }
    expect(isExportFormat('docx')).toBe(false)
  })
})

/** 验证工作栏菜单与桌面溢出项的状态派生。 */
describe('工作栏选项派生', () => {
  /** 验证选中节点数不足三个时等距分布保持禁用。 */
  it('按选中数量控制等距分布与窄栏编辑项可用性', () => {
    const twoSelected = buildAlignOptions(2)
    expect(
      twoSelected.find((item) => item.value === 'horizontal')?.disabled,
    ).toBe(true)
    expect(
      twoSelected.find((item) => item.value === 'vertical')?.disabled,
    ).toBe(true)

    const threeSelected = buildAlignOptions(3)
    expect(
      threeSelected.find((item) => item.value === 'horizontal')?.disabled,
    ).toBe(false)

    const compact = buildCompactEditOptions(
      {
        isEditable: true,
        readonly: false,
        busy: false,
        hasNodes: true,
        canUndo: true,
        canRedo: false,
        selectionCount: 1,
        hasEdgeSelection: false,
      },
      buildAlignOptions(1),
    )
    expect(compact.find((item) => item.value === 'undo')?.disabled).toBe(false)
    expect(compact.find((item) => item.value === 'redo')?.disabled).toBe(true)
    expect(compact.find((item) => item.value === 'left')?.disabled).toBe(true)
    expect(compact.find((item) => item.value === 'remove')?.disabled).toBe(
      false,
    )
  })

  /** 验证桌面工具项按编辑态、只读态与预览态生成对应项集。 */
  it('桌面工具项按编辑态和只读态输出对应提示与选中计数', () => {
    const editable = buildDesktopToolItems({
      isEditable: true,
      readonly: false,
      busy: false,
      hasNodes: true,
      canUndo: true,
      canRedo: true,
      selectionCount: 2,
      hasEdgeSelection: false,
    })
    expect(editable.some((item) => item.id === 'selection')).toBe(true)
    expect(editable.find((item) => item.id === 'align')?.disabled).toBe(false)

    const readonlyItems = buildDesktopToolItems({
      isEditable: false,
      readonly: true,
      busy: false,
      hasNodes: true,
      canUndo: false,
      canRedo: false,
      selectionCount: 0,
      hasEdgeSelection: false,
    })
    expect(
      readonlyItems.find((item) => item.id === 'modeHint')?.label,
    ).toContain('只读模式')

    const previewItems = buildDesktopToolItems({
      isEditable: false,
      readonly: false,
      busy: false,
      hasNodes: true,
      canUndo: false,
      canRedo: false,
      selectionCount: 0,
      hasEdgeSelection: false,
    })
    expect(
      previewItems.find((item) => item.id === 'modeHint')?.label,
    ).toContain('图纸宽度')
  })
})
