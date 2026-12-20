/** @fileoverview 真实导航完成、取消及中止后的页面标题契约。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createMemoryHistory,
  createRouter,
  isNavigationFailure,
  NavigationFailureType,
} from 'vue-router'

import { resetEmbedContext } from '@/features/embed/context'
import { installAuthGuard } from '@/router/guards'

/** 创建用于验证页面标题更新的路由实例。 */
function createTitleRouter() {
  const component = { render: () => null }
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: '/source',
        component,
        meta: { anonymous: true, title: '孪生编辑器' },
      },
      {
        path: '/target',
        component,
        meta: { anonymous: true, title: '大屏编辑器' },
      },
      { path: '/plain', component, meta: { anonymous: true } },
    ],
  })
  installAuthGuard(router)
  return router
}

/** 创建一个可由外部手动完成的延迟 Promise。 */
function deferred() {
  let settle: (() => void) | null = null
  const promise = new Promise<void>((resolve) => {
    settle = resolve
  })
  return {
    promise,
    /** 完成当前延迟 Promise。 */
    resolve() {
      if (settle === null) throw new Error('deferred 尚未初始化')
      settle()
    },
  }
}

const previousTitle = document.title

beforeEach(() => {
  setActivePinia(createPinia())
  resetEmbedContext()
  localStorage.clear()
})

afterEach(() => {
  document.title = previousTitle
  resetEmbedContext()
  localStorage.clear()
})

/** 验证不同导航结果下的页面标题行为。 */
describe('导航后的页面标题', () => {
  /** 验证离页守卫中止导航时保留原页面标题。 */
  it('离页守卫中止时保留当前页面标题', async () => {
    const router = createTitleRouter()
    await router.push('/source')
    router.beforeEach((to) => to.path !== '/target')

    const failure = await router.push('/target')

    expect(isNavigationFailure(failure, NavigationFailureType.aborted)).toBe(
      true,
    )
    expect(router.currentRoute.value.path).toBe('/source')
    expect(document.title).toBe('孪生编辑器 · 数字孪生平台')
  })

  /** 验证被后续导航取消的慢导航不会覆盖最终标题。 */
  it('被后续导航取消的慢导航不能覆盖最终页面标题', async () => {
    const router = createTitleRouter()
    await router.push('/source')
    const entered = deferred()
    const release = deferred()
    router.beforeEach(async (to) => {
      if (to.path !== '/target') return true
      entered.resolve()
      await release.promise
      return true
    })

    const pending = router.push('/target')
    await entered.promise
    await router.push('/plain')
    release.resolve()
    const failure = await pending

    expect(isNavigationFailure(failure, NavigationFailureType.cancelled)).toBe(
      true,
    )
    expect(router.currentRoute.value.path).toBe('/plain')
    expect(document.title).toBe('数字孪生平台')
  })

  /** 验证重复导航同一路由时保留当前标题。 */
  it('重复导航保留当前页面标题', async () => {
    const router = createTitleRouter()
    await router.push('/source')

    const failure = await router.push('/source')

    expect(isNavigationFailure(failure, NavigationFailureType.duplicated)).toBe(
      true,
    )
    expect(document.title).toBe('孪生编辑器 · 数字孪生平台')
  })

  /** 验证成功导航应用路由标题并在缺省时回落平台名称。 */
  it('成功导航应用目标标题，无标题路由回落平台名', async () => {
    const router = createTitleRouter()
    await router.push('/source')
    await router.push('/target')
    expect(document.title).toBe('大屏编辑器 · 数字孪生平台')

    await router.push('/plain')
    expect(document.title).toBe('数字孪生平台')
  })
})
