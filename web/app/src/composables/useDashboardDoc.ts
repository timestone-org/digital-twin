/** @fileoverview 大屏文档的加载、保存、元数据更新与版本冲突状态管理。 */

import { ref, type Ref } from 'vue'
import type { DashboardPayload } from '@dt/contracts'
import { useWorkspaceDashboard } from '@/features/workspace/useWorkspaceDashboard'

import type { DashboardPatchInput, ReplaceLayoutInput } from '@/api/dashboard'
import {
  VERSION_CONFLICT_MESSAGE,
  createLoader,
  createMetaSaver,
  createSaver,
  type DashboardLoadOptions,
  type DocState,
} from '@/features/dashboard/docIo'

export { VERSION_CONFLICT_MESSAGE }

/** 大屏文档状态与读写操作契约。 */
export interface DashboardDoc {
  /** 当前加载资源的递增版本号。 */
  readonly resourceVersion: number
  dashboard: Ref<DashboardPayload | null>
  loading: Ref<boolean>
  saving: Ref<boolean>
  error: Ref<string | null>
  /** 版本冲突提示；非空时表示需阻止继续保存。 */
  conflict: Ref<string | null>
  /** 加载指定大屏；被后续加载取代时返回空值。 */
  load: (
    dashboardId: string,
    options?: DashboardLoadOptions,
  ) => Promise<DashboardPayload | null>
  /** 整树替换保存；成功返回新文档，冲突或失败返回空值。 */
  save: (input: ReplaceLayoutInput) => Promise<DashboardPayload | null>
  /** 保存大屏元数据并更新为服务端返回的最新版本。 */
  saveMeta: (patch: DashboardPatchInput) => Promise<DashboardPayload | null>
  /** 取消在途请求并释放资源。 */
  dispose: () => void
}

/** 创建大屏文档状态与读写操作。 */
export function useDashboardDoc(): DashboardDoc {
  const state: DocState = {
    dashboard: ref<DashboardPayload | null>(null),
    loading: ref(false),
    saving: ref(false),
    error: ref<string | null>(null),
    conflict: ref<string | null>(null),
  }
  const { load, dispose } = createLoader(state)
  useWorkspaceDashboard(() => state.dashboard.value)
  return {
    ...state,
    /** 读取当前文档资源的加载版本号。 */
    get resourceVersion() {
      return state.loadGeneration ?? 0
    },
    load,
    save: createSaver(state),
    saveMeta: createMetaSaver(state),
    dispose,
  }
}
