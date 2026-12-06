/**
 * @fileoverview OPC UA 服务端管理面的接口封装。组件不直接发请求，一律经这里。
 *
 * ⚠ 创建实例、创建节点、写节点值三处必须带 `Idempotency-Key`：网络抖动导致的
 * 重试在没有幂等键时会**建两个实例**或**向上位机暴露的节点写两次**。
 */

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

export type OpcuaPageQuery = {
  q?: string | undefined
  page?: number | undefined
  size?: number | undefined
}

export { newIdempotencyKey }

function opcua<T>(
  path: string,
  options: Parameters<typeof requestData>[1] = {},
): Promise<T> {
  return requestData<T>(path, { ...options, baseUrl: OPCUA_BASE_URL })
}

function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/* ---------------- 实例 ---------------- */

export async function listInstances(
  query: OpcuaPageQuery = {},
): Promise<Page<OpcuaInstance>> {
  return await opcua<Page<OpcuaInstance>>('/instances', { query })
}

export async function getInstance(instanceId: string): Promise<OpcuaInstance> {
  return await opcua<OpcuaInstance>(`/instances/${instanceId}`)
}

/** 下载与实例证书指纹对应的公开 DER 证书。 */
export function downloadServerCertificate(
  instanceId: string,
  signal: AbortSignal,
): Promise<Blob> {
  return requestBytes(`/instances/${instanceId}/server-certificates/current`, {
    baseUrl: OPCUA_BASE_URL,
    signal,
  })
}

export async function getPortPool(): Promise<OpcuaPortPool> {
  return await opcua<OpcuaPortPool>('/instances/port-pool')
}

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

export async function updateInstance(
  instanceId: string,
  input: OpcuaInstanceUpdateInput,
): Promise<OpcuaInstance> {
  return await opcua<OpcuaInstance>(`/instances/${instanceId}`, {
    method: 'PUT',
    body: input,
  })
}

export async function deleteInstance(instanceId: string): Promise<void> {
  await request(`/instances/${instanceId}`, {
    method: 'DELETE',
    baseUrl: OPCUA_BASE_URL,
  })
}

/** 起停与重启。⚠ 停与重启都会断开该实例上全部上位机会话。 */
export async function actOnInstance(
  instanceId: string,
  verb: 'start' | 'stop' | 'restart',
): Promise<OpcuaInstanceAction> {
  return await opcua<OpcuaInstanceAction>(`/instances/${instanceId}:${verb}`, {
    method: 'POST',
  })
}

/* ---------------- 地址空间 ---------------- */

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

export async function getNode(
  instanceId: string,
  nodeId: string,
  signal?: AbortSignal,
): Promise<OpcuaNode> {
  return await opcua<OpcuaNode>(`/instances/${instanceId}/nodes/${nodeId}`, {
    signal,
  })
}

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

export async function deleteNode(
  instanceId: string,
  nodeId: string,
): Promise<void> {
  await request(`/instances/${instanceId}/nodes/${nodeId}`, {
    method: 'DELETE',
    baseUrl: OPCUA_BASE_URL,
  })
}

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

/** ⚠ 写值改变的是上位系统读到的现场数据，不是一个本地草稿。 */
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

/* ---------------- 会话与凭据 ---------------- */

export async function listSessions(
  instanceId: string,
): Promise<OpcuaSession[]> {
  return await opcua<OpcuaSession[]>(`/instances/${instanceId}/sessions`)
}

export async function listCredentials(
  instanceId: string,
): Promise<OpcuaCredential[]> {
  return await opcua<OpcuaCredential[]>(`/instances/${instanceId}/credentials`)
}

/** ⚠ 回执里的明文口令只此一次，之后任何接口都取不到。 */
export async function createCredential(
  instanceId: string,
  input: { username: string; password?: string | null },
): Promise<OpcuaCredentialCreated> {
  return await opcua<OpcuaCredentialCreated>(
    `/instances/${instanceId}/credentials`,
    { method: 'POST', body: input },
  )
}

export async function deleteCredential(
  instanceId: string,
  credentialId: string,
): Promise<void> {
  await request(`/instances/${instanceId}/credentials/${credentialId}`, {
    method: 'DELETE',
    baseUrl: OPCUA_BASE_URL,
  })
}

export async function listTrustedCertificates(
  instanceId: string,
): Promise<OpcuaTrustedCertificate[]> {
  return await opcua<OpcuaTrustedCertificate[]>(
    `/instances/${instanceId}/trusted-certificates`,
  )
}

export async function addTrustedCertificate(
  instanceId: string,
  certificatePem: string,
): Promise<OpcuaTrustedCertificate> {
  return await opcua<OpcuaTrustedCertificate>(
    `/instances/${instanceId}/trusted-certificates`,
    { method: 'POST', body: { certificate_pem: certificatePem } },
  )
}

export async function deleteTrustedCertificate(
  instanceId: string,
  certificateId: string,
): Promise<void> {
  await request(
    `/instances/${instanceId}/trusted-certificates/${certificateId}`,
    { method: 'DELETE', baseUrl: OPCUA_BASE_URL },
  )
}
