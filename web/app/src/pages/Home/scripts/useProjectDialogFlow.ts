/** @fileoverview 项目新建、设置保存与删除弹窗的业务操作与状态。 */
import { ref, type Ref } from 'vue'
import { useConfirm, useToast } from '@dt/ui'

import {
  createProject,
  deleteProject,
  listDashboards,
  updateProject,
} from '@/api/dashboard'
import type { ProjectSummary } from '@/api/dashboardWire'
import { describeError } from '@/composables/useAsyncList'
import { useWorkspace, type Workspace } from '@/features/workspace/context'
import type { NewProjectPayload, ProjectSettingsPayload } from './payloads'

const PROJECT_DASHBOARDS_PAGE_SIZE = 200 // 删除项目前查询下属大屏的单页上限

/** 项目弹窗流程的状态与操作集合。 */
export interface ProjectDialogFlow {
  busy: Ref<boolean>
  /** 创建新项目并返回其标识。 */
  create: (input: NewProjectPayload) => Promise<string | null>
  save: (projectId: string, payload: ProjectSettingsPayload) => Promise<boolean>
  /** 经用户确认后删除项目。 */
  remove: (project: ProjectSummary) => Promise<boolean>
}

/** 项目弹窗流程共享的提示、确认与忙碌状态上下文。 */
interface Context {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  workspace: Workspace | null
  busy: Ref<boolean>
}

/**
 * 收集当前工作区已打开页签中的大屏标识。
 * @param workspace 当前工作区页签会话
 */
function collectOpenDashboardIds(workspace: Workspace | null): Set<string> {
  const ids = new Set<string>()
  if (workspace === null) return ids
  for (const tab of workspace.tabs.value) {
    const dashboardId = tab.route.params['dashboardId']
    if (typeof dashboardId === 'string') ids.add(dashboardId)
  }
  return ids
}

/**
 * 查询指定项目下且当前已在工作区打开的大屏标识集合。
 * @param projectId 待删除的项目标识
 * @param openIds 当前工作区已打开的大屏标识集合
 */
async function findProjectOpenDashboardIds(
  projectId: string,
  openIds: ReadonlySet<string>,
): Promise<Set<string>> {
  const matched = new Set<string>()
  if (openIds.size === 0) return matched
  let page = 1
  let seen = 0
  try {
    while (matched.size < openIds.size) {
      const current = await listDashboards({
        projectId,
        page,
        size: PROJECT_DASHBOARDS_PAGE_SIZE,
      })
      for (const item of current.items) {
        if (openIds.has(item.id)) matched.add(item.id)
      }
      seen += current.items.length
      if (
        current.items.length === 0 ||
        seen >= current.total ||
        current.items.length < current.size
      ) {
        break
      }
      page += 1
    }
  } catch {
    return matched
  }
  return matched
}

/**
 * 在忙碌状态下执行项目操作并在失败时返回默认值。
 * @param context 共享提示与状态上下文
 * @param task 待执行的项目操作
 * @param fallback 失败时的默认返回值
 */
async function withBusy<TResult>(
  context: Context,
  task: () => Promise<TResult>,
  fallback: TResult,
): Promise<TResult> {
  context.busy.value = true
  try {
    return await task()
  } catch (caught) {
    context.toast.error(describeError(caught))
    return fallback
  } finally {
    context.busy.value = false
  }
}

/**
 * 创建新项目并提示结果。
 * @param context 共享提示与状态上下文
 * @param input 新建项目参数
 */
async function create(
  context: Context,
  input: NewProjectPayload,
): Promise<string | null> {
  return withBusy(
    context,
    async () => {
      const made = await createProject(input)
      context.toast.success(`已创建项目「${made.name}」`)
      return made.id
    },
    null,
  )
}

/**
 * 保存指定项目的设置并提示结果。
 * @param context 共享提示与状态上下文
 * @param projectId 目标项目标识
 * @param payload 项目设置内容
 */
async function save(
  context: Context,
  projectId: string,
  payload: ProjectSettingsPayload,
): Promise<boolean> {
  return withBusy(
    context,
    async () => {
      await updateProject(projectId, payload)
      context.toast.success('项目设置已保存')
      return true
    },
    false,
  )
}

/**
 * 经用户确认后删除指定项目。
 * @param context 共享提示与状态上下文
 * @param project 待删除的项目
 */
async function remove(
  context: Context,
  project: ProjectSummary,
): Promise<boolean> {
  const agreed = await context.confirm.ask({
    title: '删除项目',
    message:
      `删除项目「${project.name}」将同时删除项目内的 ${project.dashboardCount} 张大屏，` +
      '且无法恢复。',
    confirmText: '删除',
    danger: true,
  })
  if (!agreed) return false
  return withBusy(
    context,
    async () => {
      const openIds = collectOpenDashboardIds(context.workspace)
      const evictedIds = await findProjectOpenDashboardIds(project.id, openIds)
      await deleteProject(project.id)
      if (evictedIds.size > 0) {
        context.workspace?.evict((tab) => {
          const dashboardId = tab.route.params['dashboardId']
          return typeof dashboardId === 'string' && evictedIds.has(dashboardId)
        })
      }
      context.toast.success('项目已删除')
      return true
    },
    false,
  )
}

/** 提供项目新建、设置保存与删除弹窗的操作。 */
export function useProjectDialogFlow(): ProjectDialogFlow {
  const context: Context = {
    toast: useToast(),
    confirm: useConfirm(),
    workspace: useWorkspace(),
    busy: ref(false),
  }
  return {
    busy: context.busy,
    create: (input) => create(context, input),
    save: (projectId, payload) => save(context, projectId, payload),
    remove: (project) => remove(context, project),
  }
}
