/** @fileoverview 工作流定时训练与训练后发布契约。 */
/** 工作流定时训练计划。 */
export interface ModelingSchedule {
  pipeline_id: string
  is_enabled: boolean
  interval_minutes: number
  auto_publish: boolean
  next_run_at: string | null
  last_run_at: string | null
  last_run_id: string | null
  last_error: string | null
  revision: number
  updated_at: string | null
}

/** 更新工作流定时训练计划的请求参数。 */
export interface ModelingScheduleInput {
  is_enabled: boolean
  interval_minutes: number
  auto_publish: boolean
  first_run_at?: string | null
  expected_revision: number
}

/** 训练完成后的模型发布状态。 */
export type ModelingPublicationStatus =
  'not_requested' | 'pending' | 'published' | 'failed' | 'skipped'
