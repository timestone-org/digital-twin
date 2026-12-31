/** @fileoverview OPC UA 真实结构地址空间的树节点展开、变量勾选与空对象节点防护契约测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DOMWrapper, VueWrapper } from '@vue/test-utils'
import type { CollectSource } from '@dt/contracts'

import * as collectApi from '@/api/collect'
import BrowsePanel from '@/pages/Collect/components/BrowsePanel.vue'
import { useAuthStore } from '@/stores/auth'
import { REAL_TREE, ROOT, walkFixture } from '@/testing/collectAddressSpace'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/collect/opcua/s1/browse', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const toastError = vi.fn()
const toastSuccess = vi.fn()
const toastWarning = vi.fn()
const toastInfo = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: vi.fn().mockResolvedValue(true) }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: toastInfo,
      warning: toastWarning,
    }),
  }
})

/** 构造测试用 OPC UA 数据源对象。 */
function source(): CollectSource {
  return {
    id: 's1',
    name: '演示监控系统',
    code: 'scada_opcua',
    description: null,
    protocol: 'opcua',
    endpoint: 'opc.tcp://scada.example.test:4840',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 0,
    live_point_limit: 1000,
    runtime: {
      state: 'online',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: 'c1',
      updated_at: null,
    },
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/** 设置具有采集全权限的登录用户状态。 */
function signIn(): void {
  const codes = ['collect:view', 'collect:operate', 'collect:manage']
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  } as never
  auth.accessToken = 'token'
}

/** 挂载地址空间浏览面板并等待根节点加载完成。 */
async function render(): Promise<VueWrapper> {
  vi.spyOn(collectApi, 'browseSource').mockImplementation(
    (_sourceId: string, parent: string | null) =>
      Promise.resolve({
        items: REAL_TREE[parent ?? ROOT] ?? [],
        continuation_token: null,
        has_more: false,
      }),
  )
  vi.spyOn(collectApi, 'browseSubtree').mockImplementation(
    (_sourceId: string, parent: string | null) =>
      Promise.resolve(walkFixture(REAL_TREE, parent)),
  )
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
    items: [],
    page: 1,
    size: 100,
    total: 0,
  })
  const wrapper = mount(BrowsePanel, { props: { source: source() } })
  await flushPromises()
  return wrapper
}

/**
 * 展开浏览树中所有可展开的节点。
 * @param wrapper 已挂载的浏览面板包装器
 */
async function expandAll(wrapper: VueWrapper): Promise<void> {
  for (let round = 0; round < 8; round += 1) {
    const closed = wrapper.findAll('button[aria-label="展开"]')
    if (closed.length === 0) return
    for (const one of closed) {
      await one.trigger('click')
      await flushPromises()
    }
  }
}

/**
 * 获取浏览树中全部复选框输入元素。
 * @param wrapper 已挂载的浏览面板包装器
 */
function boxes(wrapper: VueWrapper): DOMWrapper<Element>[] {
  return wrapper.findAll('label.dt-checkbox').map((one) => one.find('input'))
}

/**
 * 判断复选框是否属于叶子变量节点。
 * @param target 目标复选框元素包装器
 */
function isVariableBox(target: DOMWrapper<Element>): boolean {
  return target.attributes('aria-label') === undefined
}

/**
 * 按无障碍标签查找对应的复选框元素。
 * @param wrapper 已挂载的浏览面板包装器
 * @param aria 目标无障碍标签文本
 */
function findByAria(
  wrapper: VueWrapper,
  aria: string,
): DOMWrapper<Element> | undefined {
  return wrapper
    .findAll('label.dt-checkbox')
    .map((one) => one.find('input'))
    .find((one) => one.attributes('aria-label') === aria)
}

/**
 * 按无障碍标签获取对应的复选框元素，缺失时抛错。
 * @param wrapper 已挂载的浏览面板包装器
 * @param aria 目标无障碍标签文本
 */
function boxByAria(wrapper: VueWrapper, aria: string): DOMWrapper<Element> {
  const found = findByAria(wrapper, aria)
  if (found === undefined) throw new Error(`找不到 aria=${aria} 的勾选框`)
  return found
}

/**
 * 逐层展开节点直到目标复选框可见。
 * @param wrapper 已挂载的浏览面板包装器
 * @param aria 目标复选框的无障碍标签文本
 */
async function openUntil(
  wrapper: VueWrapper,
  aria: string,
): Promise<DOMWrapper<Element>> {
  for (let round = 0; round < 8; round += 1) {
    const found = findByAria(wrapper, aria)
    if (found !== undefined) return found
    const closed = wrapper.findAll('button[aria-label="展开"]')
    if (closed.length === 0) break
    for (const one of closed) {
      await one.trigger('click')
      await flushPromises()
    }
  }
  throw new Error(`展不出 aria=${aria} 的勾选框`)
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  toastError.mockReset()
  toastSuccess.mockReset()
  toastWarning.mockReset()
  toastInfo.mockReset()
  signIn()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 真实地址空间浏览与节点勾选契约。 */
describe('真实地址空间', () => {
  /** 验证树可展开且同时包含变量节点与对象节点。 */
  it('展得开，且树上确实既有变量也有对象节点', async () => {
    const wrapper = await render()
    await expandAll(wrapper)
    const all = boxes(wrapper)

    expect(all.filter(isVariableBox).length).toBeGreaterThan(10)
    expect(all.filter((one) => !isVariableBox(one)).length).toBeGreaterThan(3)
  })

  /** 验证所有可见变量节点均可正常勾选。 */
  it('⚠ 每一个变量都勾得上——一个勾不上就是现场那个「有些不行」', async () => {
    const wrapper = await render()
    await expandAll(wrapper)
    const stuck: string[] = []

    for (const target of boxes(wrapper).filter(isVariableBox)) {
      await target.setValue(true)
      await flushPromises()
      if (!(target.element as HTMLInputElement).checked) {
        stuck.push(target.attributes('id') ?? '?')
      }
    }

    expect(stuck).toEqual([])
  })

  /** 验证空对象节点勾选后不会保持选中状态。 */
  it('⚠ 空对象节点勾了之后不许留下一个「看起来勾上了」的框', async () => {
    const wrapper = await render()
    const target = await openUntil(wrapper, '全选「VendorServerInfo」下的点位')

    await target.setValue(true)
    await flushPromises()

    expect((target.element as HTMLInputElement).checked).toBe(false)
    expect(wrapper.text()).not.toContain('已选')
  })

  /** 验证勾选空节点未选中任何点位时给出提示信息。 */
  it('⚠ 勾了没选上任何点位时要说出来，不许一声不吭', async () => {
    const wrapper = await render()
    const target = await openUntil(wrapper, '全选「VendorServerInfo」下的点位')

    await target.setValue(true)
    await flushPromises()

    expect(toastInfo).toHaveBeenCalledTimes(1)
    expect(toastInfo.mock.calls[0]?.[0]).toContain('当前节点下无可选点位')
  })

  /** 验证展开确认空节点后不再渲染其勾选框。 */
  it('⚠ 展开过一次之后，空节点连勾选框都不该留着', async () => {
    const wrapper = await render()
    await expandAll(wrapper)

    const empty = wrapper
      .findAll('label.dt-checkbox')
      .map((one) => one.find('input'))
      .find(
        (one) =>
          one.attributes('aria-label') === '全选「VendorServerInfo」下的点位',
      )

    expect(empty).toBeUndefined()
  })

  /** 验证勾选对象节点时仅发起一次整棵子树请求。 */
  it('⚠ 勾一个上层节点只打一次接口，不是一层一趟', async () => {
    const wrapper = await render()
    const browse = vi.mocked(collectApi.browseSource)
    const afterRoot = browse.mock.calls.length

    await boxByAria(wrapper, '全选「Server」下的点位').setValue(true)
    await flushPromises()

    expect(vi.mocked(collectApi.browseSubtree)).toHaveBeenCalledTimes(1)
    expect(browse.mock.calls.length).toBe(afterRoot)
  })

  /** 验证包含变量的对象节点可正常整棵勾选。 */
  it('有变量的对象节点照常整棵勾上', async () => {
    const wrapper = await render()
    await expandAll(wrapper)

    await boxByAria(wrapper, '全选「ServerCapabilities」下的点位').setValue(
      true,
    )
    await flushPromises()

    expect(wrapper.text()).toContain('已选')
  })
})
