/** @fileoverview 项目自定义主题的增删改查接口封装。 */
import type { ProjectThemeMode, ProjectThemePayload } from '@dt/contracts'

import { request, requestData } from './client'
import { idempotent, onPlatform } from './dashboard'
import type { ProjectThemeWire } from './projectThemesWire'
import { toProjectTheme } from './projectThemesWire'
import { newIdempotencyKey } from './idempotency'

export const THEME_NOT_FOUND_CODE = 41019 // 主题不存在的业务错误码

/** 创建项目自定义主题的输入参数。 */
export interface ProjectThemeCreateInput {
  name: string
  mode: ProjectThemeMode
  tokens: Record<string, unknown> // 主题语义 token 取值
}

/** 更新项目自定义主题的输入参数。 */
export interface ProjectThemePatchInput {
  name?: string | undefined
  mode?: ProjectThemeMode | undefined
  tokens?: Record<string, unknown> | undefined // 整体替换的主题语义 token 取值
}

/**
 * 查询指定项目下的自定义主题列表。
 * @param projectId 项目标识
 */
export async function listProjectThemes(
  projectId: string,
): Promise<ProjectThemePayload[]> {
  const rows = await requestData<ProjectThemeWire[]>(
    `/dashboard-projects/${projectId}/themes`,
    onPlatform(),
  )
  return rows.map(toProjectTheme)
}

/**
 * 新建一套主题。
 * @param projectId 项目 id
 * @param input 主题名、明暗档与 token 取值
 * @param key 幂等键
 */
export async function createProjectTheme(
  projectId: string,
  input: ProjectThemeCreateInput,
  key: string = newIdempotencyKey(),
): Promise<ProjectThemePayload> {
  const wire = await requestData<ProjectThemeWire>(
    `/dashboard-projects/${projectId}/themes`,
    onPlatform({
      method: 'POST',
      body: { name: input.name, mode: input.mode, tokens: input.tokens },
      headers: idempotent(key),
    }),
  )
  return toProjectTheme(wire)
}

/**
 * 改一套主题，只发给了的那几项。
 * @param projectId 项目 id
 * @param themeId 主题 id
 * @param patch 要改的字段
 * @param key 幂等键
 */
export async function updateProjectTheme(
  projectId: string,
  themeId: string,
  patch: ProjectThemePatchInput,
  key: string = newIdempotencyKey(),
): Promise<ProjectThemePayload> {
  const body: Record<string, unknown> = {}
  if (patch.name !== undefined) body.name = patch.name
  if (patch.mode !== undefined) body.mode = patch.mode
  if (patch.tokens !== undefined) body.tokens = patch.tokens
  const wire = await requestData<ProjectThemeWire>(
    `/dashboard-projects/${projectId}/themes/${themeId}`,
    onPlatform({ method: 'PATCH', body, headers: idempotent(key) }),
  )
  return toProjectTheme(wire)
}

/**
 * 删除指定项目下的自定义主题。
 * @param projectId 项目标识
 * @param themeId 主题标识
 */
export async function deleteProjectTheme(
  projectId: string,
  themeId: string,
): Promise<void> {
  await request<null>(
    `/dashboard-projects/${projectId}/themes/${themeId}`,
    onPlatform({ method: 'DELETE' }),
  )
}
