/** @fileoverview 恢复地址指定的层级图，并同步已打开项目的地址。 */
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'
import { ERROR_CODES } from '@dt/contracts'
import { computed, ref, watch } from 'vue'
import {
  useRoute,
  useRouter,
  type LocationQuery,
  type RouteLocationNormalized,
} from 'vue-router'
import type { useHierarchyProjects } from './useHierarchyProjects'
import type { useHierarchySaving } from './useHierarchySaving'

const INVALID_ADDRESS = { text: '层级图项目地址无效。', canRetry: false }

function projectAddressError(error: unknown) {
  if (error instanceof BizError) {
    if (
      error.code === ERROR_CODES.hierarchyProjectUnavailable ||
      error.code === ERROR_CODES.permissionRequired
    ) {
      return { text: '该项目已删除或当前账号无权查看。', canRetry: false }
    }
    if (error.code === ERROR_CODES.validationFailed) return INVALID_ADDRESS
  }
  return { text: `暂时无法打开该项目。${describeError(error)}`, canRetry: true }
}

export function useHierarchyProjectAddress(
  projects: ReturnType<typeof useHierarchyProjects>,
  saving: ReturnType<typeof useHierarchySaving>,
  isAvailable: () => boolean,
) {
  const route = useRoute()
  const router = useRouter()
  const projectId = computed(() => route.query['project'])
  const bookmark = useBookmarkRead(projects, saving)
  const restore = () => bookmark.restore(projectId.value)

  async function update(id: string | undefined): Promise<void> {
    if (router.currentRoute.value.path !== route.path) return
    if (route.query['project'] === id) return
    await router.replace({
      path: route.path,
      query: { ...route.query, project: id },
      hash: route.hash,
    })
  }

  function requiresGuard(
    to: RouteLocationNormalized,
    from: RouteLocationNormalized,
  ) {
    const id = to.query['project']
    return id !== from.query['project'] && id !== saving.projectId.value
  }

  watch(projectId, () => (isAvailable() ? restore() : undefined))
  watch(saving.projectId, (id) => (id ? update(id) : undefined))
  return {
    projectId,
    issue: bookmark.issue,
    restore,
    requiresGuard,
    showList: () => update(undefined),
  }
}

function useBookmarkRead(
  projects: ReturnType<typeof useHierarchyProjects>,
  saving: ReturnType<typeof useHierarchySaving>,
) {
  const issue = ref<{ text: string; canRetry: boolean } | null>(null)

  async function restore(id: LocationQuery[string] | undefined): Promise<void> {
    issue.value = null
    if (typeof id === 'string' && id.trim() !== '') {
      if (id === saving.projectId.value) {
        projects.cancelRead()
        return
      }
      await projects.open(id, {
        saveCurrent: false,
        onError: (error) => {
          saving.install(null)
          issue.value = projectAddressError(error)
        },
      })
      return
    }
    projects.cancelRead()
    saving.install(null)
    if (id !== undefined) issue.value = INVALID_ADDRESS
  }

  return { issue, restore }
}
