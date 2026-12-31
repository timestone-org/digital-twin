/** @fileoverview 部件详情弹窗的打开目标、装配选中状态与配置对账管理。 */
import type { TwinPart } from '@dt/twin-config'
import { partAssembly } from '@dt/twin-config'
import { ref, shallowRef, type Ref, type ShallowRef } from 'vue'

/** 部件详情弹窗状态与操作契约。 */
export interface PartDetail {
  /** 当前弹出的根部件，关闭时为空。 */
  part: ShallowRef<TwinPart | null>
  /** 当前选中的装配子部件 ID，空串表示根部件。 */
  currentId: Ref<string>
  /** 外部模型或材质变更版本号。 */
  revision: Ref<number>
  /** 打开指定部件详情。 */
  open: (part: TwinPart) => void
  /** 切换装配树内当前查看的部件。 */
  select: (partId: string) => void
  /** 关闭详情弹窗并清空选中状态。 */
  close: () => void
  /** 通知预览视图失效并需要重建。 */
  invalidate: () => void
  /** 按最新部件列表校准打开与选中状态。 */
  sync: (parts: readonly TwinPart[]) => void
}

/** 创建部件详情弹窗状态控制器。 */
export function usePartDetail(): PartDetail {
  const part = shallowRef<TwinPart | null>(null)
  const currentId = ref('')
  const revision = ref(0)

  return {
    part,
    currentId,
    revision,
    open: (next) => {
      part.value = next
      currentId.value = ''
    },
    select: (partId) => {
      currentId.value = partId
    },
    close: () => {
      part.value = null
      currentId.value = ''
    },
    invalidate: () => {
      revision.value += 1
    },
    sync: (parts) => {
      const open = part.value
      if (open === null) return
      const next = parts.find((item) => item.id === open.id) ?? null
      part.value = next
      if (next === null) {
        currentId.value = ''
        return
      }
      const inAssembly = partAssembly(parts, next.id).some(
        (node) => node.part.id === currentId.value,
      )
      if (!inAssembly) currentId.value = ''
    },
  }
}
