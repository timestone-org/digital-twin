/** @fileoverview 提供模块整页子编辑器的打开入口，并在离开前确认保存未保存的大屏修改。 */
import type { ModuleSubEditor } from '@dt/contracts'
import type { GetModuleManifest } from '@dt/runtime'
import { provide } from 'vue'
import type { ComputedRef } from 'vue'
import { useRouter } from 'vue-router'

import type { DashboardEditor } from '@/composables/useDashboardEditor'
import { EDITOR_SUB_EDITOR_KEY } from '@/features/dashboard/editorContext'

/** 子编辑器入口初始化依赖。 */
export interface SubEditorEntryDeps {
  dashboardId: () => string
  /** 当前选中节点 ID 引用。 */
  selectedId: ComputedRef<string | null>
  /** 判断布局或元数据是否存在未保存变更。 */
  isDirty: () => boolean
  /** 执行大屏保存操作。 */
  save: () => Promise<unknown>
  confirm: {
    ask: (input: {
      title: string
      message: string
      confirmText: string
      danger: boolean
    }) => Promise<boolean>
  }
  toast: { error: (message: string) => void }
}

/**
 * 创建并下发模块子编辑器打开入口，存在未保存变更时先确认并保存。
 * @param deps 路由参数、脏状态、保存与反馈依赖
 */
export function useSubEditorEntry(
  deps: SubEditorEntryDeps,
): (subEditor: ModuleSubEditor) => void {
  const router = useRouter()

  /**
   * 校验选中节点与保存状态后跳转至目标子编辑器。
   * @param subEditor 目标子编辑器配置
   */
  async function open(subEditor: ModuleSubEditor): Promise<void> {
    const nodeId = deps.selectedId.value
    if (nodeId === null) return

    if (deps.isDirty()) {
      const go = await deps.confirm.ask({
        title: '保存后打开编辑器',
        message:
          '目标编辑器将直接保存到服务器。为避免丢失当前修改，请先保存大屏。',
        confirmText: '保存并打开',
        danger: false,
      })
      if (!go) return
      await deps.save()
      if (deps.isDirty()) return
    }

    const target = {
      name: subEditor.routeName,
      params: { dashboardId: deps.dashboardId(), nodeId },
    }
    try {
      await router.push(target)
    } catch {
      deps.toast.error(
        `打不开「${subEditor.label}」：路由 ${subEditor.routeName} 不存在`,
      )
    }
  }

  /**
   * 触发打开指定子编辑器的流程。
   * @param subEditor 目标子编辑器配置
   */
  const enter = (subEditor: ModuleSubEditor): void => void open(subEditor)
  provide(EDITOR_SUB_EDITOR_KEY, enter)
  return enter
}

/**
 * 选中指定节点并打开其声明的子编辑器，未声明时不执行操作。
 * @param editor 编辑器状态
 * @param getManifest 模块清单查询函数
 * @param enter 子编辑器统一打开入口
 * @param nodeId 目标节点 ID
 */
export function openSubEditor(
  editor: DashboardEditor,
  getManifest: GetModuleManifest,
  enter: (subEditor: ModuleSubEditor) => void,
  nodeId: string,
): void {
  const node = editor.nodes.value.find((one) => one.id === nodeId)
  const sub =
    node === undefined ? undefined : getManifest(node.moduleType)?.subEditor
  if (sub === undefined) return
  editor.select(nodeId)
  editor.flush()
  enter(sub)
}
