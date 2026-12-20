/** @fileoverview 权限目录页的分组展示、关键词过滤、持有标记、异常重试与视图切换测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { PermissionCatalog, PermissionItem } from '@dt/contracts'

import * as authApi from '@/api/auth'
import PermissionsPage from '@/pages/System/Permissions/index.vue'
import { useAuthStore } from '@/stores/auth'

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({ path: '/system/permissions', query: {} }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

/**
 * 构造权限目录项测试数据。
 *
 * @param over 需要覆盖的权限项字段。
 */
function item(over: Partial<PermissionItem> = {}): PermissionItem {
  return {
    id: 'p1',
    code: 'user:view',
    name: '查看用户与角色',
    description: '只读',
    group_code: 'user',
    group_label: '用户与角色',
    sort_order: 10,
    kind: 'view',
    is_builtin: true,
    ...over,
  }
}

// 权限目录测试数据
const CATALOG: PermissionCatalog = {
  items: [],
  groups: [
    {
      code: 'user',
      label: '用户与角色',
      items: [
        item(),
        item({ id: 'p2', code: 'user:grant', name: '授予权限', kind: 'admin' }),
      ],
    },
    {
      code: 'route',
      label: '路由规则',
      items: [
        item({
          id: 'p3',
          code: 'route_rule:manage',
          name: '管理路由规则',
          group_code: 'route',
          group_label: '路由规则',
          kind: 'manage',
        }),
        item({
          id: 'p4',
          code: 'route_rule:apply',
          name: '下发路由规则',
          description: null,
          group_code: 'route',
          group_label: '路由规则',
          kind: 'operate',
          is_builtin: false,
        }),
      ],
    },
  ],
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.spyOn(authApi, 'fetchPermissionCatalog').mockResolvedValue(CATALOG)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 按指定持有权限码挂载权限目录页。
 *
 * @param held 当前账号持有的权限码列表。
 */
async function render(held: string[] = []) {
  const auth = useAuthStore()
  auth.user = { permissions: held } as never
  auth.accessToken = 'token'
  const wrapper = mount(PermissionsPage)
  await flushPromises()
  return wrapper
}

/** 权限目录页表格视图与基础交互测试。 */
describe('权限目录页', () => {
  /** 验证权限目录按分组展示全部权限码。 */
  it('按分组铺开全部权限码', async () => {
    const wrapper = await render()
    expect(wrapper.text()).toContain('用户与角色')
    expect(wrapper.text()).toContain('路由规则')
    expect(wrapper.text()).toContain('user:view')
  })

  /** 验证每组显示对应的权限码数量。 */
  it('每组标出这组有几个码', async () => {
    expect((await render()).text()).toContain('2 个码')
  })

  /** 验证权限档位标签按后端字段渲染。 */
  it('档位按后端字段打标，不靠前端猜', async () => {
    const text = (await render()).text()
    expect(text).toContain('高危')
    expect(text).toContain('查看')
    expect(text).toContain('管理')
  })

  /** 验证已持有的权限码显示持有标记。 */
  it('标出我持有哪些码', async () => {
    const wrapper = await render(['user:view'])
    expect(wrapper.text()).toContain('持有')
  })

  /** 验证关键词可按权限码与名称过滤目录。 */
  it('关键词按码与名称过滤', async () => {
    const wrapper = await render()
    await wrapper.find('input').setValue('route_rule')
    expect(wrapper.text()).toContain('管理路由规则')
    expect(wrapper.text()).not.toContain('查看用户与角色')
  })

  /** 验证整组无匹配结果时不展示该分组。 */
  it('整组被过滤空时整组不渲染，而不是留一个空壳', async () => {
    const wrapper = await render()
    await wrapper.find('input').setValue('route_rule')
    expect(wrapper.text()).not.toContain('用户与角色')
  })

  /** 验证无匹配权限码时显示空态提示。 */
  it('没有命中时给空态提示', async () => {
    const wrapper = await render()
    await wrapper.find('input').setValue('不存在的码')
    expect(wrapper.text()).toContain('没有匹配的权限码')
  })

  /** 验证加载失败时展示原因并支持点击重试。 */
  it('取数失败时给原因与重试入口，点了会再拉一次', async () => {
    const { TransportError } = await import('@/api/client')
    const fetchIt = vi
      .spyOn(authApi, 'fetchPermissionCatalog')
      .mockRejectedValueOnce(new TransportError(0, '无法连接服务器'))
      .mockResolvedValueOnce(CATALOG)
    const wrapper = await render()
    expect(wrapper.text()).toContain('无法连接服务器')
    await wrapper
      .findAll('button')
      .filter((node) => node.text() === '重试')[0]
      ?.trigger('click')
    await flushPromises()
    expect(fetchIt).toHaveBeenCalledTimes(2)
    expect(wrapper.text()).toContain('user:view')
  })

  /** 验证切换为卡片视图后仍展示同一批权限码。 */
  it('可以切成卡片视图，同一批码还在', async () => {
    const wrapper = await render()
    await wrapper.find('[aria-label="卡片视图"]').trigger('click')
    expect(wrapper.find('table').exists()).toBe(false)
    expect(wrapper.text()).toContain('user:view')
  })
})

/**
 * 挂载权限目录页并切换为卡片视图。
 *
 * @param held 当前账号持有的权限码列表。
 */
async function renderCards(held: string[] = []) {
  const wrapper = await render(held)
  await wrapper.find('[aria-label="卡片视图"]').trigger('click')
  return wrapper
}

/**
 * 获取各权限卡片中的档位标签元素。
 *
 * @param wrapper 页面挂载包装器。
 */
function kindTagsOf(wrapper: VueWrapper) {
  return wrapper
    .findAll('.permission-card')
    .map((card) => card.find('.dt-tag--md'))
}

/** 权限目录页卡片视图展示与过滤测试。 */
describe('权限目录页的卡片视图', () => {
  /** 验证卡片视图使用专属权限卡片展示。 */
  it('卡片视图走本页专属卡，而不是通用卡的字段表', async () => {
    const wrapper = await renderCards()
    expect(wrapper.findAll('.permission-card').length).toBe(4)
    expect(wrapper.find('dl').exists()).toBe(false)
  })

  /** 验证四种权限档位均显示独立文字标签。 */
  it('四档各有自己的文字，颜色不是唯一通道', async () => {
    const labels = kindTagsOf(await renderCards()).map((tag) => tag.text())
    expect(labels).toEqual(
      expect.arrayContaining(['查看', '高危', '管理', '操作']),
    )
  })

  /** 验证四种权限档位具有可区分的图标与样式。 */
  it('四档各有自己的图形与色意，一眼能分开', async () => {
    const tags = kindTagsOf(await renderCards())
    expect(tags.every((tag) => tag.find('svg').exists())).toBe(true)
    expect(new Set(tags.map((tag) => tag.attributes('style'))).size).toBe(4)
  })

  /** 验证卡片与表格视图的档位文案保持一致。 */
  it('档位文案与表格视图逐字相同，两种视图不许各说各话', async () => {
    const table = (await render()).text()
    const cards = (await renderCards()).text()
    for (const label of ['查看', '管理', '操作', '高危']) {
      expect(table).toContain(label)
      expect(cards).toContain(label)
    }
  })

  /** 验证卡片上明确标注持有与未持有状态文字。 */
  it('持有与未持有在卡片上都有文字，不靠颜色分辨', async () => {
    const wrapper = await renderCards(['user:view'])
    const texts = wrapper.findAll('.permission-card').map((card) => card.text())
    expect(texts.filter((text) => text.includes('未持有')).length).toBe(3)
    expect(
      texts.filter((text) => text.includes('持有') && !text.includes('未持有'))
        .length,
    ).toBe(1)
  })

  /** 验证表格与卡片视图的持有标记一致。 */
  it('持有标记与表格视图一致：同一个码两边都说持有', async () => {
    expect((await render(['user:view'])).text()).toContain('持有')
    expect((await renderCards(['user:view'])).text()).toContain('持有')
  })

  /** 验证关键词过滤会同步筛选展示的权限卡片。 */
  it('关键词过滤后卡片跟着少，留下的还是那几张', async () => {
    const wrapper = await renderCards()
    await wrapper.find('input').setValue('route_rule')
    const texts = wrapper.findAll('.permission-card').map((card) => card.text())
    expect(texts.length).toBe(2)
    expect(texts.join('|')).toContain('route_rule:apply')
    expect(texts.join('|')).not.toContain('user:view')
  })

  /** 验证自建权限码与缺失描述在卡片上正确占位显示。 */
  it('自建码在卡片上显式标出，没有说明的也占一行位', async () => {
    const wrapper = await renderCards()
    const card = wrapper
      .findAll('.permission-card')
      .find((node) => node.text().includes('route_rule:apply'))
    expect(card?.text()).toContain('自建')
    expect(card?.text()).toContain('—')
  })
})
