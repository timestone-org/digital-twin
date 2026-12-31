/** @fileoverview 导航清单与路由配置一致性及图标注册校验测试。 */
import { describe, expect, it } from 'vitest'

import { NAV_ITEMS, navPermissionCodes } from '@/components/layout/navItems'
import { router } from '@/router'

const leaves = NAV_ITEMS.flatMap((item) => item.children ?? [item]).filter(
  (item) => item.to !== undefined,
)

// 不纳入侧栏导航的固定路由豁免集合
const NAV_EXEMPT = new Set([
  '/dashboards',
  '/hvac/models',
  '/modeling/instances',
  '/modeling/templates',
  '/modeling/integration',
])

/** 导航清单与路由一致性测试。 */
describe('导航清单', () => {
  /** 验证旧模板路径重定向到工作流列表页。 */
  it('旧模板入口返回工作流，创建时再选择模板', () => {
    expect(
      router.getRoutes().find((route) => route.path === '/modeling/templates')
        ?.redirect,
    ).toBe('/modeling/pipelines')
  })
  /** 验证达标预测旧书签携带房间参数跳转至工作台评估页。 */
  it('达标预测旧书签在工作台打开同一房间的评估', () => {
    const old = router.resolve('/hvac/models?room=room-1')
    const redirect = old.matched.at(-1)?.redirect
    if (typeof redirect !== 'function') throw new Error('缺少房间跳转')
    expect(
      router.resolve(redirect(old, router.currentRoute.value)).fullPath,
    ).toBe('/hvac/prediction-studio?room=room-1&view=assessment')
  })
  /** 验证分析建模分组包含规定的四个子入口。 */
  it('分析建模只提供工作流、训练记录、模型与发布入口', () => {
    expect(
      NAV_ITEMS.find((item) => item.key === 'modeling')?.children?.map(
        (item) => item.to,
      ),
    ).toEqual([
      '/modeling/pipelines',
      '/modeling/runs',
      '/modeling/models',
      '/modeling/services',
    ])
  })
  /** 验证数据采集分组按协议拆分出四个独立入口。 */
  it('数据采集按协议提供四个独立菜单入口', () => {
    const collection = NAV_ITEMS.find((item) => item.key === 'collect')
    expect(
      collection?.children?.map(({ label, to }) => ({ label, to })),
    ).toEqual([
      { label: 'OPC UA 采集', to: '/collect/opcua' },
      { label: 'Modbus TCP 采集', to: '/collect/modbus-tcp' },
      { label: '西门子 S7 采集', to: '/collect/s7' },
      { label: 'HTTP / HTTPS 采集', to: '/collect/http' },
    ])
  })

  /** 验证各协议采集路由具备独立标题和采集查看权限。 */
  it.each([
    ['/collect/opcua', 'OPC UA 采集'],
    ['/collect/modbus-tcp', 'Modbus TCP 采集'],
    ['/collect/s7', '西门子 S7 采集'],
    ['/collect/http', 'HTTP / HTTPS 采集'],
  ])('%s 有独立标题且沿用采集查看权限', (path, title) => {
    const route = router.getRoutes().find((entry) => entry.path === path)
    expect(route?.meta).toMatchObject({ title, permissions: ['collect:view'] })
  })

  /** 验证每个叶子导航项均指向已注册路由。 */
  it('每个叶子项都指向一条真实存在的路由', () => {
    const paths = router.getRoutes().map((route) => route.path)
    for (const item of leaves) {
      expect(paths, item.key).toContain(item.to)
    }
  })

  /** 验证导航项权限码与目标路由权限配置完全一致。 */
  it('导航项的权限码与路由 meta 逐字一致', () => {
    for (const item of leaves) {
      const route = router.getRoutes().find((r) => r.path === item.to)
      const routeCodes = [...(route?.meta.permissions ?? [])].sort()
      const navCodes = [...navPermissionCodes(item)].sort()
      expect(navCodes, item.key).toEqual(routeCodes)
    }
  })

  /** 验证角色与权限路由支持按任意匹配权限码访问。 */
  it.each([
    ['/system/roles', ['user:view', 'role:manage']],
    ['/system/permissions', ['user:view', 'role:manage', 'route_rule:manage']],
  ])('%s 允许单独持任一对应权限码的账号访问', (path, permissions) => {
    expect(router.resolve(path).meta).toMatchObject({
      permissions,
      permissionMode: 'any',
    })
  })

  /** 验证需要权限的固定路由均已纳入导航或在豁免清单中。 */
  it('每条要权限的固定路由都进得了导航，或者被明确豁免', () => {
    const wired = new Set(leaves.map((item) => item.to))
    const stray = router
      .getRoutes()
      .filter((route) => !route.path.includes(':'))
      .filter((route) => (route.meta.permissions ?? []).length > 0)
      .map((route) => route.path)
      .filter((path) => !wired.has(path) && !NAV_EXEMPT.has(path))

    expect(stray).toEqual([])
  })

  /** 验证分组项自身不声明权限码。 */
  it('分组项自身不带权限码——可见性由子项推导', () => {
    for (const item of NAV_ITEMS) {
      if (item.children?.length) {
        expect(item.permission, item.key).toBeUndefined()
      }
    }
  })

  /** 验证全部导航项键值唯一无重复。 */
  it('key 唯一', () => {
    const keys = NAV_ITEMS.flatMap((item) => [
      item.key,
      ...(item.children ?? []).map((child) => child.key),
    ])
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证全部导航图标名称均已在图标库注册。 */
  it('图标名全部已在 DtIcon 注册表里', async () => {
    const { isIconName } = await import('@dt/ui')
    const icons = NAV_ITEMS.flatMap((item) => [
      item.icon,
      ...(item.children ?? []).map((child) => child.icon),
    ])
    expect(icons.filter((icon) => !isIconName(icon))).toEqual([])
  })
})
