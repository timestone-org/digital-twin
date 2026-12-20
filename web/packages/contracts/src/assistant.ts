/** @fileoverview AI 助手能力、会话、消息、事件与交互工具的对外类型契约。 */

// 助手支持挂载的页面工作面标识集合
export const ASSISTANT_SURFACE_KINDS = [
  'dashboard-editor',
  'twin-editor',
  'dataset-table',
  'report-editor',
  'collect-source',
  'dashboard-view',
  'twin2d-editor',
] as const

/** 助手所处的页面工作面标识。 */
export type AssistantSurfaceKind = (typeof ASSISTANT_SURFACE_KINDS)[number]

/** 技能清单条目（不含技能指令正文）。 */
export interface AssistantSkill {
  name: string
  title: string
  /** 技能简介。 */
  summary: string
  surface_kinds: string[]
  /** 使用该技能所需的权限码列表。 */
  required_codes: string[]
}

/** 可选模型配置项。 */
export interface AssistantModelProfile {
  id: string
  label: string
  /** 该模型配置当前是否可用。 */
  is_ready: boolean
  has_vision: boolean
  models: string[]
  /** 可调节的推理档位列表；为空表示不支持档位调节。 */
  efforts: string[]
}

/** 当前部署下 AI 助手的可用能力清单。 */
export interface AssistantCapability {
  /** 模型端点是否已启用。 */
  is_model_enabled: boolean
  skills: AssistantSkill[]
  /** 可用的模型配置列表。 */
  models: AssistantModelProfile[]
  /** 默认选中的模型配置 ID。 */
  default_model_id: string
  /** 允许上传的附件后缀列表。 */
  attachment_suffixes: string[]
  /** 默认选中的推理档位。 */
  default_effort: string
}

// 助手消息角色集合
export const ASSISTANT_MESSAGE_ROLES = ['user', 'assistant', 'tool'] as const

// 执行步骤种类集合
export const ASSISTANT_STEP_KINDS = [
  'model',
  'server_tool',
  'client_tool',
] as const

/** 执行步骤种类。 */
export type AssistantStepKind = (typeof ASSISTANT_STEP_KINDS)[number]

// 执行步骤状态集合
export const ASSISTANT_STEP_STATES = [
  'running',
  'awaiting_client',
  'succeeded',
  'failed',
  'aborted',
] as const

/** 执行步骤状态。 */
export type AssistantStepState = (typeof ASSISTANT_STEP_STATES)[number]

/** 单条助手执行步骤。 */
export interface AssistantStep {
  id: string
  message_id: string
  seq: number
  kind: string
  name: string
  state: string
  input_json: Record<string, unknown> | null
  output_json: Record<string, unknown> | null
  error: string | null
  started_at: string | null
  ended_at: string | null
  created_at: string
}

/** 会话中的一条消息。 */
export interface AssistantMessage {
  id: string
  session_id: string
  seq: number
  role: string
  content_json: Record<string, unknown>
  usage_json: Record<string, unknown> | null
  steps: AssistantStep[]
  created_at: string
}

/** 会话列表中的单条会话摘要。 */
export interface AssistantSession {
  id: string
  user_id: string
  title: string
  surface_kind: string
  surface_ref: string | null
  is_archived: boolean
  /** 用于并发更新校验的行版本号。 */
  row_version: number
  /** 最近一次失败的用户可见原因。 */
  last_error: string | null
  /** 会话绑定的模型配置 ID。 */
  model_profile: string | null
  reasoning_effort: string | null
  created_at: string
  updated_at: string
}

/** 会话详情，包含完整消息列表与当前执行计划。 */
export interface AssistantSessionDetail extends AssistantSession {
  messages: AssistantMessage[]
  /** 当前执行计划；无计划时为 null。 */
  plan_json: AssistantPlan | null
}

// 助手事件流支持的事件名称集合
export const ASSISTANT_EVENT_NAMES = [
  'message.delta',
  'step',
  'client_tool.request',
  'turn.done',
  'error',
  'plan',
  'context',
] as const

/** 助手事件流事件名称。 */
export type AssistantEventName = (typeof ASSISTANT_EVENT_NAMES)[number]

/** 模型当前输入上下文预算用量。 */
export interface AssistantContextUsage {
  used_tokens: number
  max_tokens: number
  percent: number
  is_estimated: boolean
  state: 'ready' | 'compressing' | 'compressed'
  compression_count: number
}

// 执行计划项状态集合
export const ASSISTANT_PLAN_STATUSES = [
  'pending',
  'in_progress',
  'done',
  'skipped',
  'failed',
] as const

/** 执行计划项状态。 */
export type AssistantPlanStatus = (typeof ASSISTANT_PLAN_STATUSES)[number]

/** 执行计划中的单个条目。 */
export interface AssistantPlanItem {
  title: string
  status: AssistantPlanStatus
  /** 补充说明或失败原因。 */
  note: string
}

/** 助手执行计划整体快照。 */
export interface AssistantPlan {
  title: string
  state: 'active' | 'done'
  items: AssistantPlanItem[]
}

// 模型流式增量输出通道集合
export const ASSISTANT_DELTA_CHANNELS = ['text', 'reasoning'] as const

/** 模型流式增量输出通道。 */
export type AssistantDeltaChannel = (typeof ASSISTANT_DELTA_CHANNELS)[number]

/** 委托浏览器执行的客户端工具调用请求。 */
export interface AssistantToolCall {
  /** 调用唯一标识。 */
  call_id: string
  name: string
  arguments: Record<string, unknown>
}

/** 解析后的参考附件文本摘要。 */
export interface AssistantParsedAttachment {
  /** 内容超上限时是否已截断。 */
  is_truncated: boolean
  /** 展开后的附件文本内容。 */
  text: string
  /** 附件解析概况说明。 */
  summary: string
}

export const ASSISTANT_ASK_TOOL = 'user.ask' // 内建向用户提问工具名

/** 提问交互中的一个备选项。 */
export interface AssistantAskOption {
  /** 回执提交使用的选项值。 */
  value: string
  /** 展示给用户的选项文案。 */
  label: string
  /** 选项补充说明。 */
  hint?: string
}

/** 向用户发起结构化提问的参数。 */
export interface AssistantAskRequest {
  question: string
  options: AssistantAskOption[]
  allow_multiple: boolean
  allow_free_text: boolean
  /** 自由文本输入框的提示文案。 */
  free_text_label: string | null
}

/** 用户对提问的回答回执。 */
export interface AssistantAskAnswer {
  picked: string[]
  free_text: string | null
  is_cancelled: boolean
}

/** 客户端工具执行回执。 */
export interface AssistantToolResult {
  call_id: string
  output?: unknown
  error?: string | null
}

/** 仅提交回执不推进对话的请求体。 */
export interface AssistantReceipts {
  tool_results: AssistantToolResult[]
}

/** 回执受理确认结果。 */
export interface AssistantReceiptsAck {
  accepted_call_ids: string[]
}

export const ASSISTANT_MCP_CONFIRM_TOOL = 'mcp.confirm_write' // MCP 写操作确认工具名

/** 待确认 MCP 写操作的准备信息。 */
export interface AssistantMcpWritePrepare {
  call_id: string
  tool_name: string
  arguments: Record<string, unknown>
  target: string
  impact: string
  ticket: string
  expires_at: string
}

/** 用户对 MCP 写操作的确认决定。 */
export interface AssistantMcpWriteDecision {
  ticket: string
  confirm: boolean
}

/** MCP 写操作执行或拒绝的结果。 */
export interface AssistantMcpWriteResult {
  call_id: string
  output: unknown
  error: string | null
}
