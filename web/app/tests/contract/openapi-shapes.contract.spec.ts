/** @fileoverview 验证认证与权限相关前端契约类型与 auth-server OpenAPI 规范的字段一致性。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type {
  ApiEnvelope,
  ApiKey,
  ApiKeySecret,
  AuthUser,
  EmbedAccessToken,
  EmbedSessionResult,
  FieldError,
  Page,
  PermissionCatalog,
  PermissionGroup,
  PermissionItem,
  RoleRef,
  RoleSummary,
  RouteRule,
  SessionResult,
  TokenPair,
  UserListItem,
} from '@dt/contracts'

/** OpenAPI 模型定义精简结构。 */
interface OpenApiSchema {
  properties?: Record<string, unknown>
}

// auth-server OpenAPI 规范文件路径
const SPEC_PATH = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'auth-server',
  'openapi.json',
)

const schemas = (
  JSON.parse(readFileSync(SPEC_PATH, 'utf8')) as {
    components: { schemas: Record<string, OpenApiSchema> }
  }
).components.schemas

/** 对象属性键集合的类型映射。 */
type Keys<T> = Record<keyof T, true>

// 待比对的认证规范模型与前端字段集合映射
const SHAPES: Record<string, Record<string, true>> = {
  UserListItemOut: {
    id: true,
    username: true,
    email: true,
    full_name: true,
    avatar_url: true,
    phone: true,
    is_active: true,
    last_login_at: true,
    created_at: true,
    updated_at: true,
    role: true,
    direct_permission_count: true,
  } satisfies Keys<UserListItem>,

  UserDetailOut: {
    id: true,
    username: true,
    email: true,
    full_name: true,
    avatar_url: true,
    phone: true,
    is_active: true,
    last_login_at: true,
    created_at: true,
    updated_at: true,
    role: true,
    role_permissions: true,
    direct_permissions: true,
    permissions: true,
  } satisfies Keys<AuthUser>,

  RoleRef: {
    id: true,
    name: true,
    description: true,
    is_builtin: true,
  } satisfies Keys<RoleRef>,

  RoleOut: {
    id: true,
    name: true,
    description: true,
    is_builtin: true,
    created_at: true,
    updated_at: true,
    permissions: true,
    user_count: true,
  } satisfies Keys<RoleSummary>,

  RouteRuleOut: {
    id: true,
    path_pattern: true,
    http_method: true,
    permission_codes: true,
    match_mode: true,
    priority: true,
    is_enabled: true,
    is_builtin: true,
    description: true,
    created_at: true,
    updated_at: true,
  } satisfies Keys<RouteRule>,

  PermissionOut: {
    id: true,
    code: true,
    name: true,
    description: true,
    group_code: true,
    group_label: true,
    sort_order: true,
    kind: true,
    is_builtin: true,
  } satisfies Keys<PermissionItem>,

  PermissionGroupOut: {
    code: true,
    label: true,
    items: true,
  } satisfies Keys<PermissionGroup>,

  PermissionCatalogOut: {
    items: true,
    groups: true,
  } satisfies Keys<PermissionCatalog>,

  TokenPairOut: {
    access_token: true,
    refresh_token: true,
    token_type: true,
    expires_in_s: true,
  } satisfies Keys<TokenPair>,

  SessionOut: {
    token: true,
    user: true,
  } satisfies Keys<SessionResult>,

  AccessTokenOut: {
    access_token: true,
    token_type: true,
    expires_in_s: true,
  } satisfies Keys<EmbedAccessToken>,

  EmbedSessionOut: {
    token: true,
    user: true,
  } satisfies Keys<EmbedSessionResult>,

  FieldErrorOut: {
    field: true,
    code: true,
    message: true,
  } satisfies Keys<FieldError>,

  ApiKeyOut: {
    id: true,
    user_id: true,
    name: true,
    prefix: true,
    is_active: true,
    expires_at: true,
    last_used_at: true,
    revoked_at: true,
    created_at: true,
  } satisfies Keys<ApiKey>,

  ApiKeySecretOut: {
    api_key: true,
    secret: true,
  } satisfies Keys<ApiKeySecret>,

  Page_UserListItemOut_: {
    items: true,
    page: true,
    size: true,
    total: true,
  } satisfies Keys<Page<UserListItem>>,

  ApiResponse_UserDetailOut_: {
    code: true,
    message: true,
    data: true,
    trace_id: true,
    details: true,
  } satisfies Keys<Required<ApiEnvelope<AuthUser>>>,
}

/** 校验认证契约类型的字段与 OpenAPI 规范一致。 */
describe('@dt/contracts 与 openapi.json 的字段一致', () => {
  /** 校验单个模型的字段集合与规范定义完全匹配。 */
  it.each(Object.keys(SHAPES))('%s', (schemaName) => {
    const schema = schemas[schemaName]
    expect(schema, `openapi.json 里没有 ${schemaName}`).toBeDefined()
    const actual = Object.keys(schema?.properties ?? {}).sort()
    const declared = Object.keys(SHAPES[schemaName] ?? {}).sort()
    expect(actual).toEqual(declared)
  })

  /** 校验密钥读面不含明文且仅签发回执携带密钥明文。 */
  it('密钥的读面永远没有明文——只有签发回执带 secret', () => {
    const readKeys = Object.keys(schemas.ApiKeyOut?.properties ?? {})
    expect(readKeys).not.toContain('secret')
    expect(readKeys).not.toContain('hashed_secret')
    expect(Object.keys(schemas.ApiKeySecretOut?.properties ?? {})).toContain(
      'secret',
    )
  })

  /** 校验用户列表项与详情出参字段结构区分明确。 */
  it('列表项与详情不是同一个形状——混用会在运行时取到 undefined', () => {
    const listKeys = Object.keys(schemas.UserListItemOut?.properties ?? {})
    expect(listKeys).not.toContain('direct_permissions')
    expect(listKeys).not.toContain('permissions')
    expect(listKeys).toContain('direct_permission_count')
  })
})
