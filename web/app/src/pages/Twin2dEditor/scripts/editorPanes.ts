/** @fileoverview 2D 孪生编辑器的主分栏与舞台分栏布局配置。 */
import type { ResizablePane } from '@dt/ui'

// 编辑器左中右主分栏配置
export const TWIN_2D_EDITOR_PANES: readonly ResizablePane[] = [
  { id: 'outline', label: '大纲', size: 20, minSize: 180 },
  { id: 'stage', label: '画布', size: 55, minSize: 280 },
  { id: 'inspector', label: '检查器', size: 25, minSize: 240 },
]

// 中栏画布分栏配置
const CANVAS_PANE: ResizablePane = {
  id: 'canvas',
  label: '画布',
  size: 75,
  minSize: 180,
}

// 中栏配置问题分栏配置
const ISSUES_PANE: ResizablePane = {
  id: 'issues',
  label: '配置问题',
  size: 25,
  minSize: 80,
}

/**
 * 返回中栏上下分栏配置，开启问题面板时包含诊断栏。
 * @param showIssues 是否显示配置问题栏
 */
export function twin2dStagePanes(
  showIssues: boolean,
): readonly ResizablePane[] {
  return showIssues ? [CANVAS_PANE, ISSUES_PANE] : [CANVAS_PANE]
}
