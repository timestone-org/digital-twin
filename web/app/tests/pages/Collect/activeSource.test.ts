/**
 * @fileoverview 采集页选中数据源与地址栏查询参数双向同步契约测试。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { Router } from 'vue-router'

import {
  SOURCE_QUERY_KEY,
  useActiveSource,
  type ActiveSource,
} from '@/pages/Collect/scripts/useActiveSource'

const PAGE = '/collect/opcua' // 采集页测试路由路径

enableAutoUnmount(afterEach)

/**
 * 断言选中源控制器已初始化并返回。
 * @param api 待校验的控制器实例
 */
function must(api: ActiveSource | null): ActiveSource {
  if (api === null) throw new Error('composable 还没装起来')
  return api
}

/**
 * 使用真实内存路由挂载选中源测试宿主。
 * @param initial 初始路由地址
 */
async function mountActive(initial: string = PAGE) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: PAGE, component: { template: '<div />' } }],
  })
  await router.push(initial)
  await router.isReady()

  let created: ActiveSource | null = null
  const host = defineComponent({
    /** 初始化并捕获选中数据源控制器。 */
    setup() {
      created = useActiveSource()
      return () => h('div')
    },
  })
  const wrapper = mount(host, { global: { plugins: [router] } })
  return { wrapper, router, api: () => must(created) }
}

/**
 * 读取当前路由中的选中数据源参数。
 * @param router 测试路由实例
 */
function queryId(router: Router): unknown {
  return router.currentRoute.value.query[SOURCE_QUERY_KEY]
}

/** 验证从地址栏读取并响应选中数据源变化。 */
describe('从地址栏读', () => {
  /** 验证初始地址携带源参数时直接使用该源。 */
  it('带着 source 进来就认它，不再落到第一个', async () => {
    const { api } = await mountActive(`${PAGE}?${SOURCE_QUERY_KEY}=src-9`)

    expect(api().activeId.value).toBe('src-9')
  })

  /** 验证未携带源参数时保持未选中。 */
  it('没带就是没选中', async () => {
    const { api } = await mountActive()

    expect(api().activeId.value).toBeNull()
  })

  /** 验证重复的源参数按未指定处理。 */
  it('同名参数出现两次时按没给处理，不猜是哪一个', async () => {
    const { api } = await mountActive(
      `${PAGE}?${SOURCE_QUERY_KEY}=a&${SOURCE_QUERY_KEY}=b`,
    )

    expect(api().activeId.value).toBeNull()
  })

  /** 验证路由变化时页面选中态随之更新。 */
  it('地址栏变了页面跟着走：粘一条链接进来 / 前进后退都靠它', async () => {
    const { router, api } = await mountActive()

    await router.push(`${PAGE}?${SOURCE_QUERY_KEY}=src-2`)
    await flushPromises()

    expect(api().activeId.value).toBe('src-2')
  })
})

/** 验证选中数据源变更同步回地址栏的契约。 */
describe('往地址栏写', () => {
  /** 验证组件销毁后调用选择不再改写路由或选中态。 */
  it('页面销毁后才完成的创建不能改写地址栏或选中态', async () => {
    const { wrapper, router, api } = await mountActive()
    const replace = vi.spyOn(router, 'replace')
    wrapper.unmount()

    api().select('late-created')
    await flushPromises()

    expect(replace).not.toHaveBeenCalled()
    expect(api().activeId.value).toBeNull()
  })

  /** 验证选择源时写入地址栏并更新选中态。 */
  it('选一个源就写进地址栏', async () => {
    const { router, api } = await mountActive()

    api().select('src-1')
    await flushPromises()

    expect(queryId(router)).toBe('src-1')
    expect(api().activeId.value).toBe('src-1')
  })

  /** 验证写回地址栏使用替换而非新增历史记录。 */
  it('用 replace 不用 push：否则点过五个源要按五次返回才走得掉', async () => {
    const { router, api } = await mountActive()
    const replace = vi.spyOn(router, 'replace')
    const push = vi.spyOn(router, 'push')

    api().select('src-1')
    await flushPromises()

    expect(replace).toHaveBeenCalledTimes(1)
    expect(push).not.toHaveBeenCalled()
  })

  /** 验证选中源未变化时不重复改写地址栏。 */
  it('选中没变就不写：轮询每 10 秒对一次账，不该刷出一串历史', async () => {
    const { router, api } = await mountActive(
      `${PAGE}?${SOURCE_QUERY_KEY}=src-1`,
    )
    const replace = vi.spyOn(router, 'replace')

    api().reconcile(['src-1', 'src-2'])
    api().reconcile(['src-1', 'src-2'])
    await flushPromises()

    expect(replace).not.toHaveBeenCalled()
  })

  /** 验证更新源参数时保留路由中的其余查询参数。 */
  it('其余参数原样留着，不许被这一个键顺手抹掉', async () => {
    const { router, api } = await mountActive(`${PAGE}?tab=points`)

    api().select('src-1')
    await flushPromises()

    expect(router.currentRoute.value.query.tab).toBe('points')
  })
})

/** 验证数据源列表加载后与当前选中的对账行为。 */
describe('列表到货后的对账', () => {
  /** 验证当前源不在列表中时回退到列表首项。 */
  it('地址栏指的源不在列表里就落到第一个（链接过期或源被删）', async () => {
    const { router, api } = await mountActive(
      `${PAGE}?${SOURCE_QUERY_KEY}=gone`,
    )

    api().reconcile(['src-1', 'src-2'])
    await flushPromises()

    expect(api().activeId.value).toBe('src-1')
    expect(queryId(router)).toBe('src-1')
  })

  /** 验证列表为空时清除选中态与地址栏参数。 */
  it('列表空了就把这个键清掉，不留一条打不开的链接', async () => {
    const { router, api } = await mountActive(
      `${PAGE}?${SOURCE_QUERY_KEY}=src-1`,
    )

    api().reconcile([])
    await flushPromises()

    expect(api().activeId.value).toBeNull()
    expect(queryId(router)).toBeUndefined()
  })
})
