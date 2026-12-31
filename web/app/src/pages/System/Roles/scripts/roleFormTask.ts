/**
 * @fileoverview 角色表单任务类型定义，区分新建与编辑两种模式。
 */

import type { RoleSummary } from '@dt/contracts'

/** 角色表单弹窗的任务载荷类型。 */
export type RoleFormTask =
  | {
      mode: 'create'
      name: string
      description: string
      codes: readonly string[]
      /** 预填权限码的来源角色名称。 */
      seededFrom?: string
    }
  | { mode: 'edit'; role: RoleSummary }
