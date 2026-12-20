/** @fileoverview 认证与授权领域的对外类型定义及权限码常量。 */

// 权限码档位集合
export const PERMISSION_KINDS = ['view', 'manage', 'operate', 'admin'] as const
/** 权限码档位。 */
export type PermissionKind = (typeof PERMISSION_KINDS)[number]

// 平台权限码常量映射
export const PERMISSION_CODES = {
  userView: 'user:view',
  userManage: 'user:manage',
  userDelete: 'user:delete',
  userGrant: 'user:grant',
  roleManage: 'role:manage',
  routeRuleView: 'route_rule:view',
  routeRuleManage: 'route_rule:manage',
  acView: 'ac:view',
  acManage: 'ac:manage',
  hierarchyView: 'hierarchy:view',
  hierarchyManage: 'hierarchy:manage',
  opcuaView: 'opcua:view',
  opcuaOperate: 'opcua:operate',
  opcuaManage: 'opcua:manage',
  dashboardView: 'dashboard:view',
  dashboardEdit: 'dashboard:edit',
  dashboardManage: 'dashboard:manage',
  collectView: 'collect:view',
  collectOperate: 'collect:operate',
  collectManage: 'collect:manage',
  assetView: 'asset:view',
  assetManage: 'asset:manage',
  effectPluginManage: 'effect_plugin:manage',
  datasetView: 'dataset:view',
  datasetManage: 'dataset:manage',
  datasetRecordWrite: 'dataset:record:write',
  datasetOverride: 'dataset:override',
  datasetBackfill: 'dataset:backfill',
  formulaView: 'formula:view',
  formulaManage: 'formula:manage',
  reportView: 'report:view',
  reportManage: 'report:manage',
  reportRender: 'report:render',
  reportSchedule: 'report:schedule',
  modelingView: 'modeling:view',
  modelingManage: 'modeling:manage',
  modelingRun: 'modeling:run',
  modelingPublish: 'modeling:publish',
  assistantUse: 'assistant:use',
  assistantManage: 'assistant:manage',
  knowledgeUse: 'knowledge:use',
  knowledgeWrite: 'knowledge:write',
  knowledgeManage: 'knowledge:manage',
  llmView: 'llm:view',
  llmManage: 'llm:manage',
} as const

/** 已登记的权限码联合类型。 */
export type PermissionCode =
  (typeof PERMISSION_CODES)[keyof typeof PERMISSION_CODES]

/** 用户关联的角色摘要信息。 */
export interface RoleRef {
  id: string
  name: string
  description: string | null
  is_builtin: boolean
}

/** 用户列表项与详情共用的基础字段。 */
export interface UserBase {
  id: string
  username: string
  email: string
  full_name: string | null
  avatar_url: string | null
  phone: string | null
  is_active: boolean
  last_login_at: string | null
  created_at: string
  updated_at: string
  role: RoleRef
}

/** 用户列表条目（仅包含直授权限数量，不包含权限码集合）。 */
export interface UserListItem extends UserBase {
  direct_permission_count: number
}

/** 包含完整权限集合的用户详情。 */
export interface AuthUser extends UserBase {
  role_permissions: string[]
  direct_permissions: string[]
  permissions: string[]
}

/** 访问令牌与刷新令牌对。 */
export interface TokenPair {
  access_token: string
  refresh_token: string
  token_type: string
  expires_in_s: number
}

/** 登录或刷新会话返回结果。 */
export interface SessionResult {
  token: TokenPair
  user: AuthUser
}

/** 嵌入场景使用的短期访问令牌（无刷新令牌）。 */
export interface EmbedAccessToken {
  access_token: string
  token_type: string
  expires_in_s: number
}

/** 嵌入会话创建与续租返回结果。 */
export interface EmbedSessionResult {
  token: EmbedAccessToken
  user: AuthUser
}

/** 单个权限项元数据。 */
export interface PermissionItem {
  id: string
  code: string
  name: string
  description: string | null
  group_code: string
  group_label: string
  sort_order: number
  kind: PermissionKind
  is_builtin: boolean
}

/** 按业务域分组的权限列表。 */
export interface PermissionGroup {
  code: string
  label: string
  items: PermissionItem[]
}

/** 完整权限目录（包含平铺列表与分组视图）。 */
export interface PermissionCatalog {
  items: PermissionItem[]
  groups: PermissionGroup[]
}
