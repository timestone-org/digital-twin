/** @fileoverview 项目新建、设置保存与删除弹窗的业务操作与状态。 */
import { ref, type Ref } from 'vue'
import { useConfirm, useToast } from '@dt/ui'

import { createProject, deleteProject, updateProject } from '@/api/dashboard'
import type { ProjectSummary } from '@/api/dashboardWire'
import { describeError } from '@/composables/useAsyncList'
import type { NewProjectPayload, ProjectSettingsPayload } from './payloads'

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
  busy: Ref<boolean>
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
      await deleteProject(project.id)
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
    busy: ref(false),
  }
  return {
    busy: context.busy,
    create: (input) => create(context, input),
    save: (projectId, payload) => save(context, projectId, payload),
    remove: (project) => remove(context, project),
  }
}
