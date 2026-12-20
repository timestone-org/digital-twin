/**
 * @fileoverview 验证编辑器快捷键清单的平台修饰键适配、分组完整性与核心操作覆盖。
 */
import { describe, expect, it } from 'vitest'

import {
  modLabel,
  shortcutGroups,
} from '@/pages/DashboardEditor/scripts/shortcuts'

/** 验证平台修饰键显示文本映射。 */
describe('修饰键', () => {
  /** 验证苹果平台显示命令键符号而其余平台显示 Ctrl。 */
  it('Mac 系是 ⌘，其余是 Ctrl', () => {
    expect(modLabel('MacIntel')).toBe('⌘')
    expect(modLabel('iPhone')).toBe('⌘')
    expect(modLabel('Win32')).toBe('Ctrl')
    expect(modLabel('Linux x86_64')).toBe('Ctrl')
  })
})

/** 验证快捷键分组内容与关键条目完整性。 */
describe('清单', () => {
  /** 验证所有分组非空且组合键均完成修饰键替换。 */
  it('每组非空且组合串都吃到了修饰键替换', () => {
    const groups = shortcutGroups('⌘')
    expect(groups.length).toBeGreaterThanOrEqual(5)
    for (const group of groups) {
      expect(group.items.length).toBeGreaterThan(0)
    }
    const all = groups.flatMap((group) => group.items.map((item) => item.keys))
    expect(all.some((keys) => keys.includes('⌘'))).toBe(true)
    expect(all.some((keys) => keys.includes('Ctrl'))).toBe(false)
  })

  /** 验证清单包含方向键微调档位与 Shift 拖拽锁定说明。 */
  it('方向键三档与 Shift 拖拽锁定在清单里', () => {
    const all = shortcutGroups('⌘')
      .flatMap((group) => group.items)
      .map((item) => `${item.keys} ${item.desc}`)
      .join('\n')
    expect(all).toContain('Alt 方向键 1px 精调（临时忽略吸附）')
    expect(all).toContain('Shift 方向键 10 倍步进粗调')
    expect(all).toContain('Shift 拖拽 移动锁定主轴 / 缩放锁定宽高比')
  })

  /** 验证清单包含保存与撤销核心快捷键。 */
  it('保存与撤销这两条底线手势在清单里', () => {
    const all = shortcutGroups('Ctrl')
      .flatMap((group) => group.items)
      .map((item) => `${item.keys} ${item.desc}`)
      .join('\n')
    expect(all).toContain('Ctrl S')
    expect(all).toContain('撤销')
  })
})
