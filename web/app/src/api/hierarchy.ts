/** @fileoverview 层级图服务接口封装，提供能力查询、项目读写及版本恢复。 */
import type {
  HierarchyCapabilities,
  HierarchyDocument,
  HierarchyHistory,
  HierarchyPage,
  HierarchyProject,
} from '@dt/contracts'
import { HIERARCHY_BASE_URL } from '@/config/app'
import { request, requestData } from './client'
import { newIdempotencyKey } from './idempotency'

/**
 * 查询层级图服务能力配置。
 * @param signal 请求取消信号
 */
export function capabilities(
  signal?: AbortSignal,
): Promise<HierarchyCapabilities> {
  return requestData('/capabilities', {
    baseUrl: HIERARCHY_BASE_URL,
    signal,
    timeoutMs: 3000,
  })
}
/**
 * 分页查询层级图项目列表。
 * @param query 分页与搜索参数
 * @param signal 请求取消信号
 */
export function listProjects(
  query: { page: number; size: number; q: string },
  signal?: AbortSignal,
): Promise<HierarchyPage> {
  return requestData('/projects', {
    baseUrl: HIERARCHY_BASE_URL,
    query,
    signal,
  })
}
/**
 * 获取指定层级图项目详情。
 * @param id 项目标识
 * @param signal 请求取消信号
 */
export function getProject(
  id: string,
  signal?: AbortSignal,
): Promise<HierarchyProject> {
  return requestData(`/projects/${encodeURIComponent(id)}`, {
    baseUrl: HIERARCHY_BASE_URL,
    signal,
  })
}
/**
 * 新建层级图项目。
 * @param document 项目文档内容
 * @param key 幂等键
 */
export function createProject(
  document: HierarchyDocument,
  key = newIdempotencyKey(),
): Promise<HierarchyProject> {
  return requestData('/projects', {
    baseUrl: HIERARCHY_BASE_URL,
    method: 'POST',
    body: { document },
    headers: { 'Idempotency-Key': key },
  })
}
/**
 * 保存层级图项目修改。
 * @param id 项目标识
 * @param revision 当前修订版本号
 * @param document 项目文档内容
 */
export function saveProject(
  id: string,
  revision: number,
  document: HierarchyDocument,
): Promise<HierarchyProject> {
  return requestData(`/projects/${encodeURIComponent(id)}`, {
    baseUrl: HIERARCHY_BASE_URL,
    method: 'PUT',
    body: { revision, document },
  })
}
/**
 * 删除指定层级图项目。
 * @param id 项目标识
 */
export async function deleteProject(id: string): Promise<void> {
  await request(`/projects/${encodeURIComponent(id)}`, {
    baseUrl: HIERARCHY_BASE_URL,
    method: 'DELETE',
  })
}
/**
 * 查询指定层级图项目的版本历史。
 * @param id 项目标识
 * @param signal 请求取消信号
 */
export function history(
  id: string,
  signal?: AbortSignal,
): Promise<HierarchyHistory> {
  return requestData(`/projects/${encodeURIComponent(id)}/versions`, {
    baseUrl: HIERARCHY_BASE_URL,
    signal,
  })
}
/**
 * 将层级图项目恢复到指定历史版本。
 * @param id 项目标识
 * @param revision 当前修订版本号
 * @param targetRevision 目标修订版本号
 */
export function restoreProject(
  id: string,
  revision: number,
  targetRevision: number,
): Promise<HierarchyProject> {
  return requestData(`/projects/${encodeURIComponent(id)}:restore`, {
    baseUrl: HIERARCHY_BASE_URL,
    method: 'POST',
    body: { revision, target_revision: targetRevision },
  })
}
