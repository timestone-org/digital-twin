/** @fileoverview 工作台弹窗标识定义，用于统一标识当前打开的弹窗。 */

// 工作台支持的弹窗标识列表
export const WORKBENCH_DIALOGS = [
  'new-project',
  'new-dashboard',
  'project-settings',
  'import',
  'template-library',
  'share',
  'save-as-template',
  'validate',
  'unresolved-bindings',
] as const

/** 工作台弹窗标识类型。 */
export type WorkbenchDialogName = (typeof WORKBENCH_DIALOGS)[number]
