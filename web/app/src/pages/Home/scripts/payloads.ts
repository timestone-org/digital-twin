/** @fileoverview 工作台新建项目、新建大屏与项目设置表单的提交数据类型定义。 */

/** 新建项目表单提交数据。 */
export interface NewProjectPayload {
  name: string
  description: string
}

/** 新建大屏表单提交数据。 */
export interface NewDashboardPayload {
  /** 新建大屏的起始方式。 */
  startMode: 'blank' | 'cockpit' | 'copy' | 'template'
  projectId: string
  name: string
  designWidth: number
  designHeight: number
  /** 复制模式下指定的源大屏标识。 */
  sourceDashboardId?: string | undefined
  includePointBindings?: boolean | undefined
  /** 模板模式下指定的模板标识。 */
  templateId?: string | undefined
  interactionNodeMap?: Record<string, string> | undefined
}

/** 项目设置表单提交数据，themeJson 为空对象时使用默认主题。 */
export interface ProjectSettingsPayload {
  name: string
  description: string
  themeJson: Record<string, unknown>
  brandJson: Record<string, unknown>
}
