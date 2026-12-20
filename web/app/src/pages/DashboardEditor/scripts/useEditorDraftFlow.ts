/**
 * @fileoverview 管理编辑器本地自动草稿的定时保存、恢复提示以及离开页面前后的草稿守卫。
 */
import {
  onActivated,
  onBeforeUnmount,
  onDeactivated,
  onMounted,
  watch,
  type Ref,
} from 'vue'
import {
  useWorkspaceDirty,
  useWorkspaceGuard,
} from '@/features/workspace/useWorkspaceGuard'
import type { DashboardPayload } from '@dt/contracts'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import {
  DRAFT_INTERVAL_MS,
  clearDraft,
  readDraft,
  writeDraft,
  type StoredEditorMeta,
} from './editorDraft'
import type { EditorMeta } from './useEditorMeta'

/** 本地草稿流与离开守卫所需的依赖集合。 */
export interface DraftFlowDeps {
  editor: DashboardEditor
  dashboard: Ref<DashboardPayload | null>
  meta: EditorMeta
  /** 恢复编辑器吸附与栅格配置的回调。 */
  restoreEditorSection: (section: unknown) => void
  confirm: {
    ask: (input: {
      title: string
      message: string
      confirmText: string
      danger: boolean
    }) => Promise<boolean>
  }
}

/** 草稿流内部共享上下文。 */
interface DraftFlowCtx {
  deps: DraftFlowDeps
  isAlive: () => boolean
  isAnyDirty: () => boolean
  flushDraft: () => void
}

/**
 * 判断两个配置快照的值内容是否一致。
 * @param left 左侧待比较值
 * @param right 右侧待比较值
 */
function isSameJson(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null)
}

/**
 * 将本地草稿中的元数据逐项回灌至元数据草稿状态。
 * @param deps 草稿流依赖
 * @param saved 已保存的元数据草稿
 */
function restoreMeta(deps: DraftFlowDeps, saved: StoredEditorMeta): void {
  const { meta } = deps
  meta.setField('name', saved.name)
  meta.setField('description', saved.description)
  meta.setField('designWidth', saved.designWidth)
  meta.setField('designHeight', saved.designHeight)
  if (saved.themeJson !== undefined) meta.setThemeJson(saved.themeJson)
  const current = meta.draft.value?.chromeJson ?? {}
  const sections = new Set([
    ...Object.keys(current),
    ...Object.keys(saved.chromeJson),
  ])
  for (const section of sections) {
    const value = saved.chromeJson[section]
    if (isSameJson(current[section], value)) continue
    if (section === 'editor') deps.restoreEditorSection(value)
    else meta.setChromeSection(section, value)
  }
}

/**
 * 检测存在匹配的本地草稿时询问用户是否恢复。
 * @param ctx 草稿流上下文
 * @param current 当前大屏载荷
 */
async function offerRestore(
  ctx: DraftFlowCtx,
  current: DashboardPayload,
): Promise<void> {
  const { deps } = ctx
  const draft = readDraft(current.id, current.updatedAt)
  if (draft === null) return
  const restore = await deps.confirm.ask({
    title: '恢复本地草稿',
    message:
      '检测到本地草稿，其中包含页面设置和联动规则。是否恢复草稿？恢复后的布局修改可通过「撤销」还原。',
    confirmText: '恢复',
    danger: false,
  })
  const live = deps.dashboard.value
  if (
    !ctx.isAlive() ||
    live === null ||
    live.id !== current.id ||
    live.updatedAt !== current.updatedAt
  ) {
    return
  }
  if (!restore) {
    clearDraft(current.id)
    return
  }
  deps.editor.apply(() => draft.nodes)
  if (draft.meta !== null) restoreMeta(deps, draft.meta)
}

/**
 * 创建页面卸载前保存草稿并拦截未保存离开的事件处理器。
 * @param ctx 草稿流上下文
 */
function beforeUnloadOf(ctx: DraftFlowCtx): (event: BeforeUnloadEvent) => void {
  return (event) => {
    ctx.flushDraft()
    if (!ctx.isAnyDirty()) return
    event.preventDefault()
    event.returnValue = ''
  }
}

/**
 * 注册站内路由跳转前的草稿保存与确认离开守卫。
 * @param ctx 草稿流上下文
 */
function installLeaveGuard(ctx: DraftFlowCtx): void {
  useWorkspaceDirty(ctx.isAnyDirty)
  useWorkspaceGuard(async () => {
    if (!ctx.isAnyDirty()) return true
    ctx.flushDraft()
    return ctx.deps.confirm.ask({
      title: '离开编辑器',
      message:
        '当前修改已保存在本地草稿中，尚未提交至服务器。再次打开编辑器时可选择恢复草稿。',
      confirmText: '保留草稿并离开',
      danger: true,
    })
  })
}

/**
 * 初始化编辑器本地草稿流与离开守卫。
 * @param deps 草稿流依赖
 */
export function useEditorDraftFlow(deps: DraftFlowDeps): {
  flushDraft: () => void
} {
  const { editor, dashboard, meta } = deps
  let draftTimer: ReturnType<typeof setInterval> | null = null
  let alive = true

  /** 判断布局或元数据是否存在未保存修改。 */
  function isAnyDirty(): boolean {
    return editor.isDirty.value || meta.isDirty.value
  }

  /** 立即将当前未保存改动写入本地草稿。 */
  function flushDraft(): void {
    const current = dashboard.value
    if (current === null || !isAnyDirty()) return
    writeDraft(
      current.id,
      current.updatedAt,
      editor.nodes.value,
      meta.draft.value,
    )
  }

  const ctx: DraftFlowCtx = {
    deps,
    isAlive: () => alive,
    isAnyDirty,
    flushDraft,
  }
  const onBeforeUnload = beforeUnloadOf(ctx)
  installLeaveGuard(ctx)

  watch(
    () => dashboard.value?.id ?? null,
    () => {
      const current = dashboard.value
      if (current !== null) void offerRestore(ctx, current)
    },
  )

  /** 启动自动保存草稿的周期任务。 */
  function startDraftTimer(): void {
    if (draftTimer !== null) return
    draftTimer = setInterval(flushDraft, DRAFT_INTERVAL_MS)
  }

  /** 停止自动保存草稿的周期任务。 */
  function stopDraftTimer(): void {
    if (draftTimer !== null) clearInterval(draftTimer)
    draftTimer = null
  }

  onMounted(() => {
    startDraftTimer()
    window.addEventListener('beforeunload', onBeforeUnload)
    const current = dashboard.value
    if (current !== null) void offerRestore(ctx, current)
  })

  onActivated(() => {
    startDraftTimer()
  })

  onDeactivated(() => {
    flushDraft()
    stopDraftTimer()
  })

  onBeforeUnmount(() => {
    alive = false
    stopDraftTimer()
    window.removeEventListener('beforeunload', onBeforeUnload)
    flushDraft()
  })

  return { flushDraft }
}
