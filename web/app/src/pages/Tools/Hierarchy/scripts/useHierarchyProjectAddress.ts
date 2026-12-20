/** @fileoverview 层级图项目地址参数同步与按地址恢复。 */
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

const INVALID_ADDRESS = { text: '层级图项目地址无效。', canRetry: false } // 无效项目地址提示

/**
 * 将打开项目的错误转换为用户可读的地址提示信息。
 * @param error 打开项目时捕获的错误
 */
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

/**
 * 同步当前打开的项目标识与路由地址参数，并支持按地址恢复项目。
 * @param projects 层级图项目管理实例
 * @param saving 层级图保存状态实例
 * @param isAvailable 返回服务当前是否可用的函数
 */
export function useHierarchyProjectAddress(
  projects: ReturnType<typeof useHierarchyProjects>,
  saving: ReturnType<typeof useHierarchySaving>,
  isAvailable: () => boolean,
) {
  const route = useRoute()
  const router = useRouter()
  const projectId = computed(() => route.query['project'])
  const bookmark = useBookmarkRead(projects, saving)
  /** 按当前路由地址参数恢复对应项目。 */
  const restore = () => bookmark.restore(projectId.value)

  /**
   * 更新路由查询参数中的项目标识。
   * @param id 目标项目标识或空值
   */
  async function update(id: string | undefined): Promise<void> {
    if (router.currentRoute.value.path !== route.path) return
    if (route.query['project'] === id) return
    await router.replace({
      path: route.path,
      query: { ...route.query, project: id },
      hash: route.hash,
    })
  }

  /**
   * 判断路由切换是否涉及切换项目且需要触发未保存保护。
   * @param to 目标路由对象
   * @param from 当前路由对象
   */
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

/**
 * 管理按地址参数读取层级图项目的状态与错误提示。
 * @param projects 层级图项目管理实例
 * @param saving 层级图保存状态实例
 */
function useBookmarkRead(
  projects: ReturnType<typeof useHierarchyProjects>,
  saving: ReturnType<typeof useHierarchySaving>,
) {
  const issue = ref<{ text: string; canRetry: boolean } | null>(null)

  /**
   * 根据地址参数打开对应项目或清空当前编辑状态。
   * @param id 路由查询参数中的项目标识
   */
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
