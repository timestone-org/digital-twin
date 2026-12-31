/** @fileoverview 从 platform OpenAPI 生成的空调模型契约。 */
export interface HvacComplianceSchemas {
  SourceRangeOut: { end: string; start: string }
  StartupSourceCheckOut: {
    ac_unit_id: string
    available_range: HvacComplianceSchemas['SourceRangeOut'] | null
    serial: string
    status:
      | 'available'
      | 'missing_binding'
      | 'no_history'
      | 'unavailable'
      | 'not_checked'
  }
  PredictionMode: 'startup' | 'shutdown' | 'both'
  AcModelCreateIn: {
    description?: string | null
    half_life_days?: number
    name: string
    prediction_mode?: HvacComplianceSchemas['PredictionMode']
    room_id: string
    serving_sets?: string[][]
    shutdown_workflow_version_id?: string | null
    startup_workflow_version_id?: string | null
    training_pipeline_id?: string | null
  }
  MetricLimitIn: {
    lower_limit?: string | null
    metric: string
    upper_limit?: string | null
  }
  MetricLimitOut: {
    lower_limit: string | null
    metric: string
    upper_limit: string | null
  }
  WinterPeriodIn: { end: string; start: string }
  CompliancePolicyIn: {
    non_winter: HvacComplianceSchemas['MetricLimitIn'][]
    winter?: HvacComplianceSchemas['MetricLimitIn'][]
    winter_period?: HvacComplianceSchemas['WinterPeriodIn'] | null
  }
  CompliancePolicyOut: {
    effective_at: string
    effective_season: 'winter' | 'non_winter'
    non_winter: HvacComplianceSchemas['MetricLimitOut'][]
    timezone: string
    winter: HvacComplianceSchemas['MetricLimitOut'][]
    winter_period: HvacComplianceSchemas['WinterPeriodIn'] | null
  }
  EffectiveComplianceOut: {
    limits: HvacComplianceSchemas['MetricLimitOut'][]
    season: 'winter' | 'non_winter'
    serial: string
  }
  AcTrainingScheduleIn: {
    expected_revision: number
    first_run_at?: string | null
    interval_minutes: number
    is_enabled: boolean
  }
  AcTrainingScheduleOut: {
    candidate_mae?: number | null
    incumbent_mae?: number | null
    interval_minutes?: number
    is_enabled?: boolean
    last_reason?: string | null
    last_run_at?: string | null
    last_status?: string | null
    next_run_at?: string | null
    revision?: number
    sample_count?: number | null
  }
  PredictReadingsIn: {
    ac_humidity_setpoint?: number | null
    ac_temp_setpoint?: number | null
    chilled_water_supply_pressure?: number | null
    chilled_water_supply_temp?: number | null
    fan_frequency?: number | null
    fresh_air_humidity?: number | null
    fresh_air_temp?: number | null
    heat_steam_pressure?: number | null
    heat_steam_temp?: number | null
    humidify_steam_pressure?: number | null
    humidify_steam_temp?: number | null
    mixed_air_humidity?: number | null
    mixed_air_temp?: number | null
    outdoor_humidity?: number | null
    outdoor_temp?: number | null
    raw_sampled_at?: string | null
    raw_values?: Record<string, number | null> | null
    return_air_humidity?: number | null
    return_air_temp?: number | null
    sampled_at?: string | null
    supply_air_humidity?: number | null
    supply_air_temp?: number | null
    workshop_humidity_avg?: number | null
    workshop_temp_avg?: number | null
  }
  ShutdownLossPredictIn: {
    at?: string | null
    lookback_days?: number
    readings?: Record<string, HvacComplianceSchemas['PredictReadingsIn']> | null
    running_set: string[]
  }
  ShutdownLossPredictOut: {
    is_trend_unavailable?: boolean
    predicted_loss_at?: string | null
    predicted_loss_minutes?: number | null
    sample_count?: number
    shutdown_at: string
    status:
      | 'predicted'
      | 'workflow_unavailable'
      | 'insufficient_samples'
      | 'no_compliance'
      | 'incomplete_sources'
      | 'missing_readings'
    workflow_model_version_id?: string | null
  }
  WorkflowKind: 'hvac_startup' | 'hvac_shutdown' | 'hvac_shutdown_loss'
  WorkflowRunningSet: string[]
  AcWorkflowBindingIn: {
    kind: HvacComplianceSchemas['WorkflowKind']
    model_version_id: string
    running_set?: HvacComplianceSchemas['WorkflowRunningSet'] | null
    serial?: string | null
  }
  AcWorkflowBindingAssessmentOut: {
    is_eligible: boolean
    name?: string | null
    pipeline_id?: string | null
    reason?: string | null
    version?: number | null
  }
  AcWorkflowBindingOut: {
    assessment?: HvacComplianceSchemas['AcWorkflowBindingAssessmentOut'] | null
    kind: HvacComplianceSchemas['WorkflowKind']
    model_version_id: string
    running_set?: HvacComplianceSchemas['WorkflowRunningSet'] | null
    serial: string | null
  }
  AcWorkflowBindingsIn: {
    bindings: HvacComplianceSchemas['AcWorkflowBindingIn'][]
  }
  AcWorkflowCandidateOut: {
    evaluation_mae?: number | null
    evaluation_rmse?: number | null
    kind: HvacComplianceSchemas['WorkflowKind']
    model_version_id: string
    name: string
    pipeline_id: string
    running_set?: HvacComplianceSchemas['WorkflowRunningSet'] | null
    serial: string | null
    version: number
  }
}
export type StartupSourceCheck = HvacComplianceSchemas['StartupSourceCheckOut']
export type AcModelPredictionMode = HvacComplianceSchemas['PredictionMode']
export type AcModelCreateInput = HvacComplianceSchemas['AcModelCreateIn']
export type AcCompliancePolicyInput =
  HvacComplianceSchemas['CompliancePolicyIn']
export type AcCompliancePolicy = HvacComplianceSchemas['CompliancePolicyOut']
export type AcEffectiveCompliance =
  HvacComplianceSchemas['EffectiveComplianceOut']
export type AcWinterPeriod = HvacComplianceSchemas['WinterPeriodIn']
export type AcTrainingScheduleInput =
  HvacComplianceSchemas['AcTrainingScheduleIn']
export type AcTrainingSchedule = HvacComplianceSchemas['AcTrainingScheduleOut']
export type AcShutdownLossInput = HvacComplianceSchemas['ShutdownLossPredictIn']
export type AcShutdownLoss = HvacComplianceSchemas['ShutdownLossPredictOut']
export type AcWorkflowBindingInput =
  HvacComplianceSchemas['AcWorkflowBindingIn']
export type AcWorkflowBindingAssessment =
  HvacComplianceSchemas['AcWorkflowBindingAssessmentOut']
export type AcWorkflowBinding = HvacComplianceSchemas['AcWorkflowBindingOut']
export type AcWorkflowBindingsInput =
  HvacComplianceSchemas['AcWorkflowBindingsIn']
export type AcWorkflowCandidate =
  HvacComplianceSchemas['AcWorkflowCandidateOut']
