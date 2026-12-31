/** @fileoverview 提供应用级共享的权限目录状态与按需加载能力。 */

import { ref, type Ref } from 'vue'
import type { PermissionGroup } from '@dt/contracts'

import { fetchPermissionCatalog } from '@/api/auth'
import { describeError } from '@/composables/useAsyncList'

const groups = ref<PermissionGroup[]>([])
const error = ref<string | null>(null)
const ready = ref(false)
let inFlight: Promise<void> | null = null

/** 权限目录共享状态与加载方法。 */
interface Catalog {
  groups: Ref<PermissionGroup[]>
  error: Ref<string | null>
  ready: Readonly<Ref<boolean>>
  ensure: () => Promise<void>
}

/** 获取共享权限目录状态与加载方法。 */
export function usePermissionCatalog(): Catalog {
  /** 确保权限目录已加载，并复用未完成的加载过程。 */
  async function ensure(): Promise<void> {
    if (ready.value) return
    inFlight ??= fetchPermissionCatalog()
      .then((catalog) => {
        groups.value = catalog.groups
        error.value = null
        ready.value = true
      })
      .catch((caught: unknown) => {
        error.value = describeError(caught)
      })
      .finally(() => {
        inFlight = null
      })
    await inFlight
  }

  return { groups, error, ready, ensure }
}

/** 重置共享权限目录缓存，仅供测试使用。 */
export function __resetPermissionCatalog(): void {
  groups.value = []
  error.value = null
  ready.value = false
  inFlight = null
}
