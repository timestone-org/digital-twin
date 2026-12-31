/** @fileoverview 项目自定义主题的查询、新增、修改与删除。 */
import { onUnmounted, ref, watch, type Ref } from 'vue'
import { useConfirm, useToast } from '@dt/ui'
import type { ProjectThemePayload } from '@dt/contracts'

import {
  createProjectTheme,
  deleteProjectTheme,
  listProjectThemes,
  updateProjectTheme,
  type ProjectThemeCreateInput,
  type ProjectThemePatchInput,
} from '@/api/projectThemes'
import { describeError } from '@/composables/useAsyncList'

/** 主题写入结果的回调签名。 */
export type ThemeWriteDone = (ok: boolean) => void

/** 项目自定义主题列表及增删改操作。 */
export interface ProjectThemes {
  items: Ref<ProjectThemePayload[]>
  busy: Ref<boolean>
  load: () => Promise<void>
  add: (input: ProjectThemeCreateInput, done?: ThemeWriteDone) => Promise<void>
  edit: (
    themeId: string,
    patch: ProjectThemePatchInput,
    done?: ThemeWriteDone,
  ) => Promise<void>
  drop: (theme: ProjectThemePayload) => Promise<void>
}

/** 项目主题操作共享的状态与依赖上下文。 */
interface ThemeContext {
  projectId: () => string | null
  items: Ref<ProjectThemePayload[]>
  busy: Ref<boolean>
  isAlive: () => boolean
  begin: () => number
  isLatest: (seq: number) => boolean
  toast: ReturnType<typeof useToast>
}

/**
 * 加载当前项目的自定义主题列表。
 * @param ctx 主题操作共享上下文
 */
async function loadThemes(ctx: ThemeContext): Promise<void> {
  const id = ctx.projectId()
  if (id === null) return
  const mine = ctx.begin()
  ctx.busy.value = true
  try {
    const rows = await listProjectThemes(id)
    if (ctx.isAlive() && ctx.isLatest(mine) && ctx.projectId() === id) {
      ctx.items.value = rows
    }
  } catch {
    if (ctx.isAlive() && ctx.isLatest(mine) && ctx.projectId() === id) {
      ctx.items.value = []
    }
  } finally {
    if (ctx.isAlive() && ctx.isLatest(mine)) ctx.busy.value = false
  }
}

/**
 * 执行主题变更后重新加载列表并通知结果。
 * @param ctx 主题操作共享上下文
 * @param task 针对目标项目的主题变更任务
 * @param successMessage 操作成功时的提示文案
 * @param done 写入完成后的可选回调
 */
async function writeThemes(
  ctx: ThemeContext,
  task: (id: string) => Promise<unknown>,
  successMessage: string,
  done?: ThemeWriteDone,
): Promise<void> {
  const id = ctx.projectId()
  if (id === null) return
  const mine = ctx.begin()
  ctx.busy.value = true
  let ok = false
  try {
    await task(id)
    ok = true
    const rows = await listProjectThemes(id)
    if (ctx.isAlive() && ctx.isLatest(mine) && ctx.projectId() === id) {
      ctx.items.value = rows
      ctx.toast.success(successMessage)
    }
  } catch (caught) {
    if (ctx.isAlive() && ctx.isLatest(mine) && ctx.projectId() === id) {
      ctx.toast.error(describeError(caught))
    }
  } finally {
    if (ctx.isAlive() && ctx.isLatest(mine)) ctx.busy.value = false
  }
  if (ctx.isAlive() && ctx.isLatest(mine) && ctx.projectId() === id) done?.(ok)
}

/**
 * 管理指定项目的自定义主题列表与编辑操作。
 * @param projectId 当前项目标识的读取函数
 */
export function useProjectThemes(
  projectId: () => string | null,
): ProjectThemes {
  const confirm = useConfirm()
  let isAlive = true
  let sequence = 0
  const ctx: ThemeContext = {
    projectId,
    items: ref<ProjectThemePayload[]>([]),
    busy: ref(false),
    isAlive: () => isAlive,
    begin: () => {
      sequence += 1
      return sequence
    },
    isLatest: (seq) => seq === sequence,
    toast: useToast(),
  }

  watch(projectId, () => {
    sequence += 1
    ctx.items.value = []
    ctx.busy.value = false
  })

  onUnmounted(() => {
    isAlive = false
  })

  /**
   * 经用户确认后删除指定自定义主题。
   * @param theme 待删除的主题
   */
  async function drop(theme: ProjectThemePayload): Promise<void> {
    const id = projectId()
    if (id === null) return
    const agreed = await confirm.ask({
      title: '删除主题',
      message: `删除主题「${theme.name}」后，引用该主题的大屏将改用项目默认配色或内置配色。`,
      confirmText: '删除',
      danger: true,
    })
    if (agreed && isAlive && projectId() === id) {
      await writeThemes(
        ctx,
        (targetId) => deleteProjectTheme(targetId, theme.id),
        '主题已删除',
      )
    }
  }

  return {
    items: ctx.items,
    busy: ctx.busy,
    load: () => loadThemes(ctx),
    add: (input, done) =>
      writeThemes(
        ctx,
        (id) => createProjectTheme(id, input),
        '主题已创建',
        done,
      ),
    edit: (themeId, patch, done) =>
      writeThemes(
        ctx,
        (id) => updateProjectTheme(id, themeId, patch),
        '主题已更新',
        done,
      ),
    drop,
  }
}
