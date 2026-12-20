/** @fileoverview OPC UA 服务端管理面接口封装，提供实例、地址空间节点、会话与凭据的查询和变更能力。 */

import type {
  OpcuaCredential,
  OpcuaCredentialCreated,
  OpcuaInstance,
  OpcuaInstanceAction,
  OpcuaInstanceCreateInput,
  OpcuaInstanceUpdateInput,
  OpcuaNode,
  OpcuaNodePage,
  OpcuaNodeCreateInput,
  OpcuaNodeMutation,
  OpcuaNodeUpdateInput,
  OpcuaNodeValue,
  OpcuaNodeWrite,
  OpcuaPortPool,
  OpcuaSession,
  OpcuaTrustedCertificate,
  Page,
} from '@dt/contracts'

import { OPCUA_BASE_URL } from '@/config/app'
import { request, requestBytes, requestData } from './client'
import { newIdempotencyKey } from './idempotency'

/** OPC UA 列表分页与关键词筛选条件。 */
export type OpcuaPageQuery = {
  q?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

export { newIdempotencyKey }

/**
 * 向 OPC UA 管理服务发起请求并解包响应数据。
 * @param path 接口相对路径
 * @param options 请求配置选项
 */
function opcua<T>(
  path: string,
  options: Parameters<typeof requestData>[1] = {},
): Promise<T> {
  return requestData<T>(path, { ...options, baseUrl: OPCUA_BASE_URL })
}

/**
 * 构造包含幂等键的请求头对象。
 * @param key 请求幂等键
 */
function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/**
 * 分页查询 OPC UA 服务实例列表。
 * @param query 搜索关键词与分页参数
 */
export async function listInstances(
  query: OpcuaPageQuery = {},
): Promise<Page<OpcuaInstance>> {
  return await opcua<Page<OpcuaInstance>>('/instances', { query })
}

/**
 * 查询单个 OPC UA 服务实例详情。
 * @param instanceId 实例标识
 */
export async function getInstance(instanceId: string): Promise<OpcuaInstance> {
  return await opcua<OpcuaInstance>(`/instances/${instanceId}`)
}

/**
 * 下载指定实例当前生效的公开服务端证书。
 * @param instanceId 实例标识
 * @param signal 请求取消信号
 */
export function downloadServerCertificate(
  instanceId: string,
  signal: AbortSignal,
): Promise<Blob> {
  return requestBytes(`/instances/${instanceId}/server-certificates/current`, {
    baseUrl: OPCUA_BASE_URL,
    signal,
  })
}

/** 查询可用于分配给实例的端口池信息。 */
export async function getPortPool(): Promise<OpcuaPortPool> {
  return await opcua<OpcuaPortPool>('/instances/port-pool')
}

/**
 * 创建新的 OPC UA 服务实例。
 * @param input 实例创建参数
 * @param key 请求幂等键
 */
export async function createInstance(
  input: OpcuaInstanceCreateInput,
  key: string = newIdempotencyKey(),
): Promise<OpcuaInstance> {
  return await opcua<OpcuaInstance>('/instances', {
    method: 'POST',
    body: input,
    headers: idempotent(key),
  })
}

/**
 * 更新指定 OPC UA 服务实例配置。
 * @param instanceId 实例标识
 * @param input 实例更新参数
 */
export async function updateInstance(
  instanceId: string,
  input: OpcuaInstanceUpdateInput,
): Promise<OpcuaInstance> {
  return await opcua<OpcuaInstance>(`/instances/${instanceId}`, {
    method: 'PUT',
    body: input,
  })
}

/**
 * 删除指定 OPC UA 服务实例。
 * @param instanceId 实例标识
 */
export async function deleteInstance(instanceId: string): Promise<void> {
  await request(`/instances/${instanceId}`, {
    method: 'DELETE',
    baseUrl: OPCUA_BASE_URL,
  })
}

/**
 * 对指定实例执行启动、停止或重启操作；停止与重启会断开既有上位机会话。
 * @param instanceId 实例标识
 * @param verb 生命周期动作
 */
export async function actOnInstance(
  instanceId: string,
  verb: 'start' | 'stop' | 'restart',
): Promise<OpcuaInstanceAction> {
  return await opcua<OpcuaInstanceAction>(`/instances/${instanceId}:${verb}`, {
    method: 'POST',
  })
}

/**
 * 分页查询指定实例的地址空间节点列表。
 * @param instanceId 实例标识
 * @param query 搜索关键词与分页参数
 * @param signal 请求取消信号
 */
export async function listNodes(
  instanceId: string,
  query: OpcuaPageQuery = {},
  signal?: AbortSignal,
): Promise<OpcuaNodePage> {
  return await opcua<OpcuaNodePage>(`/instances/${instanceId}/nodes`, {
    query,
    signal,
  })
}

/**
 * 查询单个地址空间节点详情。
 * @param instanceId 实例标识
 * @param nodeId 节点标识
 * @param signal 请求取消信号
 */
export async function getNode(
  instanceId: string,
  nodeId: string,
  signal?: AbortSignal,
): Promise<OpcuaNode> {
  return await opcua<OpcuaNode>(`/instances/${instanceId}/nodes/${nodeId}`, {
    signal,
  })
}

/**
 * 在指定实例下新增地址空间节点。
 * @param instanceId 实例标识
 * @param input 节点创建参数
 * @param key 请求幂等键
 */
export async function createNode(
  instanceId: string,
  input: OpcuaNodeCreateInput,
  key: string = newIdempotencyKey(),
): Promise<OpcuaNodeMutation> {
  return await opcua<OpcuaNodeMutation>(`/instances/${instanceId}/nodes`, {
    method: 'POST',
    body: input,
    headers: idempotent(key),
  })
}

/**
 * 更新指定地址空间节点配置。
 * @param instanceId 实例标识
 * @param nodeId 节点标识
 * @param input 节点更新参数
 */
export async function updateNode(
  instanceId: string,
  nodeId: string,
  input: OpcuaNodeUpdateInput,
): Promise<OpcuaNodeMutation> {
  return await opcua<OpcuaNodeMutation>(
    `/instances/${instanceId}/nodes/${nodeId}`,
    { method: 'PUT', body: input },
  )
}

/**
 * 删除指定地址空间节点。
 * @param instanceId 实例标识
 * @param nodeId 节点标识
 */
export async function deleteNode(
  instanceId: string,
  nodeId: string,
): Promise<void> {
  await request(`/instances/${instanceId}/nodes/${nodeId}`, {
    method: 'DELETE',
    baseUrl: OPCUA_BASE_URL,
  })
}

/**
 * 读取指定地址空间节点的当前值。
 * @param instanceId 实例标识
 * @param nodeId 节点标识
 * @param signal 请求取消信号
 */
export async function readNodeValue(
  instanceId: string,
  nodeId: string,
  signal?: AbortSignal,
): Promise<OpcuaNodeValue> {
  return await opcua<OpcuaNodeValue>(
    `/instances/${instanceId}/nodes/${nodeId}/value`,
    signal === undefined ? {} : { signal },
  )
}

/**
 * 向指定地址空间节点写入实时值，变更将直接对外暴露。
 * @param instanceId 实例标识
 * @param nodeId 节点标识
 * @param value 待写入的节点值
 * @param key 请求幂等键
 */
export async function writeNodeValue(
  instanceId: string,
  nodeId: string,
  value: unknown,
  key: string = newIdempotencyKey(),
): Promise<OpcuaNodeWrite> {
  return await opcua<OpcuaNodeWrite>(
    `/instances/${instanceId}/nodes/${nodeId}:write`,
    { method: 'POST', body: { value }, headers: idempotent(key) },
  )
}

/**
 * 查询指定实例当前建立的上位机会话列表。
 * @param instanceId 实例标识
 */
export async function listSessions(
  instanceId: string,
): Promise<OpcuaSession[]> {
  return await opcua<OpcuaSession[]>(`/instances/${instanceId}/sessions`)
}

/**
 * 查询指定实例的访问凭据列表。
 * @param instanceId 实例标识
 */
export async function listCredentials(
  instanceId: string,
): Promise<OpcuaCredential[]> {
  return await opcua<OpcuaCredential[]>(`/instances/${instanceId}/credentials`)
}

/**
 * 为指定实例创建访问凭据；返回的明文口令仅在此次响应中可见。
 * @param instanceId 实例标识
 * @param input 用户名与可选口令
 */
export async function createCredential(
  instanceId: string,
  input: { username: string; password?: string | null },
): Promise<OpcuaCredentialCreated> {
  return await opcua<OpcuaCredentialCreated>(
    `/instances/${instanceId}/credentials`,
    { method: 'POST', body: input },
  )
}

/**
 * 删除指定实例的访问凭据。
 * @param instanceId 实例标识
 * @param credentialId 凭据标识
 */
export async function deleteCredential(
  instanceId: string,
  credentialId: string,
): Promise<void> {
  await request(`/instances/${instanceId}/credentials/${credentialId}`, {
    method: 'DELETE',
    baseUrl: OPCUA_BASE_URL,
  })
}

/**
 * 查询指定实例的受信任客户端证书列表。
 * @param instanceId 实例标识
 */
export async function listTrustedCertificates(
  instanceId: string,
): Promise<OpcuaTrustedCertificate[]> {
  return await opcua<OpcuaTrustedCertificate[]>(
    `/instances/${instanceId}/trusted-certificates`,
  )
}

/**
 * 向指定实例添加受信任的客户端证书。
 * @param instanceId 实例标识
 * @param certificatePem PEM 格式证书内容
 */
export async function addTrustedCertificate(
  instanceId: string,
  certificatePem: string,
): Promise<OpcuaTrustedCertificate> {
  return await opcua<OpcuaTrustedCertificate>(
    `/instances/${instanceId}/trusted-certificates`,
    { method: 'POST', body: { certificate_pem: certificatePem } },
  )
}

/**
 * 从指定实例移除受信任的客户端证书。
 * @param instanceId 实例标识
 * @param certificateId 证书标识
 */
export async function deleteTrustedCertificate(
  instanceId: string,
  certificateId: string,
): Promise<void> {
  await request(
    `/instances/${instanceId}/trusted-certificates/${certificateId}`,
    { method: 'DELETE', baseUrl: OPCUA_BASE_URL },
  )
}
