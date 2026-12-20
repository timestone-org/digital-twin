/** @fileoverview OPC UA 服务实例、节点、会话、凭据与证书契约。 */

import type { Page } from './envelope'

// OPC UA 安全策略列表
export const OPCUA_SECURITY_POLICIES = [
  'NoSecurity',
  'Basic256Sha256_Sign',
  'Basic256Sha256_SignAndEncrypt',
  'Aes128Sha256RsaOaep_Sign',
  'Aes128Sha256RsaOaep_SignAndEncrypt',
  'Aes256Sha256RsaPss_Sign',
  'Aes256Sha256RsaPss_SignAndEncrypt',
] as const
/** OPC UA 安全策略。 */
export type OpcuaSecurityPolicy = (typeof OPCUA_SECURITY_POLICIES)[number]

// OPC UA 节点数据类型列表
export const OPCUA_DATA_TYPES = [
  'boolean',
  'sbyte',
  'byte',
  'int16',
  'uint16',
  'int32',
  'uint32',
  'int64',
  'uint64',
  'float',
  'double',
  'string',
  'datetime',
  'guid',
  'byte_string',
] as const
/** OPC UA 节点数据类型。 */
export type OpcuaDataType = (typeof OPCUA_DATA_TYPES)[number]

// OPC UA 节点类别列表
export const OPCUA_NODE_CLASSES = [
  'object',
  'variable',
  'property',
  'method',
] as const
/** OPC UA 节点类别。 */
export type OpcuaNodeClass = (typeof OPCUA_NODE_CLASSES)[number]

// 支持创建的 OPC UA 节点类别列表
export const OPCUA_CREATABLE_NODE_CLASSES = [
  'object',
  'variable',
  'property',
] as const
/** 支持创建的 OPC UA 节点类别。 */
export type OpcuaCreatableNodeClass =
  (typeof OPCUA_CREATABLE_NODE_CLASSES)[number]

// 节点标识类型列表
export const OPCUA_IDENTIFIER_KINDS = ['numeric', 'string'] as const
/** 节点标识类型。 */
export type OpcuaIdentifierKind = (typeof OPCUA_IDENTIFIER_KINDS)[number]

// 实例期望运行状态列表
export const OPCUA_DESIRED_STATES = ['running', 'stopped'] as const
/** 实例期望运行状态。 */
export type OpcuaDesiredState = (typeof OPCUA_DESIRED_STATES)[number]

/** 服务器证书公开信息。 */
export interface OpcuaCertificate {
  is_download_supported?: boolean
  fingerprint: string | null
  subject: string | null
  expires_at: string | null
}

/** OPC UA 服务器实例详情。 */
export interface OpcuaInstance {
  id: string
  name: string
  description: string | null
  endpoint_path: string
  endpoint_url: string
  port: number
  namespace_uri: string
  security_policies: OpcuaSecurityPolicy[]
  is_anonymous_allowed: boolean
  is_autostart: boolean
  desired_state: OpcuaDesiredState
  is_running: boolean
  /** 是否存在需重启后生效的变更。 */
  has_pending_restart: boolean
  /** 尚未生效的字段名列表。 */
  pending_fields: string[]
  certificate: OpcuaCertificate
  node_count: number
  session_count: number
  created_at: string
  updated_at: string
}

/** 实例启停操作回执。 */
export interface OpcuaInstanceAction {
  id: string
  endpoint_url: string
  desired_state: OpcuaDesiredState
  is_running: boolean
}

/** 端口池容量与占用统计。 */
export interface OpcuaPortPool {
  total: number
  used: number
  available: number
  instance_count: number
  max_instances: number
  /** 当前空闲可分配端口列表，升序排列。 */
  free_ports: number[]
}

/** 地址空间节点定义。 */
export interface OpcuaNode {
  id: string
  instance_id: string
  parent_id: string | null
  node_class: OpcuaNodeClass
  /** 实例内唯一的节点标识。 */
  identifier: string
  identifier_kind: OpcuaIdentifierKind
  /** 完整 NodeId 字符串。 */
  node_id: string
  browse_name: string
  data_type: OpcuaDataType | null
  value_rank: number
  array_dimensions: number[] | null
  access_level: number
  initial_value: unknown
  description: string | null
  created_at: string
  updated_at: string
}

/** 地址空间节点分页结果，可携带版本标记。 */
export interface OpcuaNodePage extends Page<OpcuaNode> {
  revision?: string
}

/** 节点变更结果及待重启生效的字段列表。 */
export interface OpcuaNodeMutation {
  node: OpcuaNode
  pending_fields: string[]
}

/** 节点读取结果。 */
export interface OpcuaNodeValue {
  node_id: string
  identifier: string
  data_type: OpcuaDataType | null
  value: unknown
  is_live: boolean
}

/** 节点写入回执。 */
export interface OpcuaNodeWrite {
  node_id: string
  identifier: string
  value: unknown
}

/** 在线客户端会话摘要。 */
export interface OpcuaSession {
  session_id: string
  peer: string
  username: string | null
  connected_at: string
}

/** 客户端接入凭据摘要。 */
export interface OpcuaCredential {
  id: string
  instance_id: string
  username: string
  created_at: string
}

/** 新建凭据响应，仅本次返回明文密码。 */
export interface OpcuaCredentialCreated {
  credential: OpcuaCredential
  password: string
}

/** 受信任的客户端 X509 证书信息。 */
export interface OpcuaTrustedCertificate {
  id: string
  instance_id: string
  fingerprint: string
  subject: string
  expires_at: string | null
  created_at: string
}

/** 创建 OPC UA 实例的请求参数。 */
export interface OpcuaInstanceCreateInput {
  name: string
  namespace_uri: string
  security_policies: OpcuaSecurityPolicy[]
  description?: string | null
  endpoint_path?: string
  is_anonymous_allowed?: boolean
  is_autostart?: boolean
  /** 指定监听端口，须位于端口池空闲端口列表内；省略时自动分配。 */
  port?: number | null
}

/** 更新 OPC UA 实例的请求参数。 */
export interface OpcuaInstanceUpdateInput {
  name?: string | null
  description?: string | null
  endpoint_path?: string | null
  namespace_uri?: string | null
  security_policies?: OpcuaSecurityPolicy[] | null
  is_anonymous_allowed?: boolean | null
  is_autostart?: boolean | null
}

/** 创建地址空间节点的请求参数。 */
export interface OpcuaNodeCreateInput {
  identifier: string
  browse_name: string
  node_class?: OpcuaCreatableNodeClass
  identifier_kind?: OpcuaIdentifierKind
  parent_id?: string | null
  data_type?: OpcuaDataType | null
  value_rank?: number
  array_dimensions?: number[] | null
  access_level?: number
  initial_value?: unknown
  description?: string | null
}

/** 更新地址空间节点的请求参数，不包含不可修改的标识与维度秩。 */
export interface OpcuaNodeUpdateInput {
  browse_name?: string | null
  data_type?: OpcuaDataType | null
  access_level?: number | null
  initial_value?: unknown
  description?: string | null
}
