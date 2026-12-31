/** @fileoverview 从 platform OpenAPI 生成的建模命令与切换历史契约。 */
import type { FieldError } from './envelope'
import type { ModelingJsonValue } from './modelingDetection'
export const MODELING_COMMAND_OPERATIONS = [
  'import_pipeline',
  'create_instance',
  'configure_instance',
  'train_instance',
  'run_pipeline',
  'publish_version',
  'deploy_instance',
  'create_deployment',
  'update_deployment',
  'archive_instance',
  'restore_instance',
  'archive_version',
  'restore_version',
  'switch_deployment',
  'rollback_deployment',
  'update_version',
  'retire_version',
  'delete_deployment',
  'cancel_run',
  'deploy_run',
  'delete_run',
  'delete_pipeline',
  'create_workflow_from_template',
  'create_model_folder',
  'rename_model_folder',
  'create_pipeline_folder',
  'rename_pipeline_folder',
  'delete_pipeline_folder',
  'move_pipelines',
] as const
export type ModelingCommandOperation =
  (typeof MODELING_COMMAND_OPERATIONS)[number]

export const MODELING_COMMAND_STATES = [
  'pending',
  'unknown',
  'succeeded',
  'failed',
] as const
export type ModelingCommandState = (typeof MODELING_COMMAND_STATES)[number]

export type ModelingCommandFailure = {
  code: number
  details: FieldError[]
  message: string
}

export type ModelDeploymentSwitch = {
  created_at: string
  created_by_name: string
  deployment_code: string
  deployment_id: string | null
  from_model_version_id: string
  id: string
  is_signature_change_confirmed: boolean
  revision: number
  rollback_of_id: string | null
  to_model_version_id: string
}

export type ModelingCommand = {
  completed_at: string | null
  created_at: string
  error: ModelingCommandFailure | null
  http_status: number | null
  id: string
  is_verification_required: boolean
  operation:
    | 'import_pipeline'
    | 'create_instance'
    | 'configure_instance'
    | 'train_instance'
    | 'run_pipeline'
    | 'publish_version'
    | 'deploy_instance'
    | 'create_deployment'
    | 'update_deployment'
    | 'archive_instance'
    | 'restore_instance'
    | 'archive_version'
    | 'restore_version'
    | 'switch_deployment'
    | 'rollback_deployment'
    | 'update_version'
    | 'retire_version'
    | 'delete_deployment'
    | 'cancel_run'
    | 'deploy_run'
    | 'delete_run'
    | 'delete_pipeline'
    | 'create_workflow_from_template'
    | 'create_model_folder'
    | 'rename_model_folder'
    | 'create_pipeline_folder'
    | 'rename_pipeline_folder'
    | 'delete_pipeline_folder'
    | 'move_pipelines'
  resource_id: string | null
  result: Record<string, ModelingJsonValue> | null
  state: 'pending' | 'unknown' | 'succeeded' | 'failed'
  trace_id: string
}

export type ModelingDeletionDeployment = {
  code: string
  id: string
  is_enabled: boolean
  name: string
}

export type ModelingDeletionImpact = {
  blocked_reason: string | null
  confirmation_token: string
  deployments: ModelingDeletionDeployment[]
  formula_codes: string[]
  has_schedule: boolean
  run_count: number
  switch_count: number
  version_count: number
}

export type ModelingDeletionInput = { confirmation_token: string }
