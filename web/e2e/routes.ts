/** @fileoverview 无障碍扫描的关键页面与本地合成响应。 */
import { expect } from '@playwright/test'
import type { Locator, Page, Route } from '@playwright/test'

export const previewPort = 4173
export const previewOrigin = `http://127.0.0.1:${previewPort}`

const permissions = ['modeling:view', 'modeling:manage', 'modeling:run']
const timestamp = '2026-12-03T00:00:00.000Z'
const fixtureName = '合成冷机工作流'

const user = {
  id: '80000000-0000-4000-8000-000000000001',
  username: 'fixture',
  full_name: '扫描夹具',
  email: 'fixture@example.test',
  avatar_url: null,
  phone: null,
  is_active: true,
  last_login_at: null,
  created_at: timestamp,
  updated_at: timestamp,
  role: {
    id: '80000000-0000-4000-8000-000000000002',
    name: '合成扫描',
    description: null,
    is_builtin: false,
  },
  permissions,
  role_permissions: permissions,
  direct_permissions: [],
}

const pipeline = {
  id: '80000000-0000-4000-8000-000000000003',
  code: 'synthetic',
  name: fixtureName,
  description: '合成能耗样本',
  node_count: 3,
  folder_id: null,
  source_table_codes: [],
  created_by_name: user.full_name,
  created_at: timestamp,
  updated_at: timestamp,
}

/**
 * 将条目集合包装为单页分页对象。
 * @param items 当前页记录列表
 */
function onePage(items: readonly unknown[]) {
  return { items, total: items.length, page: 1, size: 20 }
}

const responses = new Map<string, unknown>([
  ['/api/v1/auth/users/me', user],
  ['/api/v1/platform/modeling-pipelines', onePage([pipeline])],
  ['/api/v1/platform/modeling-pipeline-folders', onePage([])],
])

/**
 * 校验登录页表单控件与密码显隐切换。
 * @param page 浏览器页面对象
 */
async function verifyLoginControls(page: Page): Promise<void> {
  const main = page.getByRole('main')
  await expect(main).toHaveCount(1)
  await expect(main.getByLabel('用户名')).toBeVisible()
  await expect(main.getByRole('button', { name: '登 录' })).toBeVisible()
  const password = main.getByLabel('密码', { exact: true })
  await expect(password).toHaveAttribute('type', 'password')
  await main.getByRole('button', { name: '显示密码' }).click()
  await expect(password).toHaveAttribute('type', 'text')
  await main.getByRole('button', { name: '隐藏密码' }).click()
  await expect(password).toHaveAttribute('type', 'password')
}

/**
 * 校验工作流列表选择列的键盘聚焦与勾选切换。
 * @param page 浏览器页面对象
 */
async function verifyWorkflowSelection(page: Page): Promise<void> {
  await expect(
    page.getByRole('columnheader', { name: '选择', exact: true }),
  ).toHaveCount(1)
  const row = page.getByRole('checkbox', { name: `选择 工作流 ${fixtureName}` })
  await expect(row).toHaveCount(1)
  await row.focus()
  await expect(row).toBeFocused()
  await expect(row).not.toBeChecked()
  await row.press('Space')
  await expect(row).toBeChecked()
  await row.press('Space')
  await expect(row).not.toBeChecked()
}

/** 无障碍扫描的目标页面定义。 */
interface ScanTarget {
  name: string
  path: string
  signedIn: boolean
  ready: (page: Page) => Locator
  blockingRules?: readonly string[]
  verifyControls?: (page: Page) => Promise<void>
}

export const targets: readonly ScanTarget[] = [
  {
    name: '登录',
    path: '/ai/login',
    signedIn: false,
    ready: (page) => page.getByRole('heading', { name: '接入控制台' }),
    blockingRules: ['landmark-one-main', 'region'],
    verifyControls: verifyLoginControls,
  },
  {
    name: '个人资料',
    path: '/ai/profile',
    signedIn: true,
    ready: (page) =>
      page.getByRole('button', { name: '修改密码', exact: true }),
  },
  {
    name: '工作流列表',
    path: '/ai/modeling/pipelines',
    signedIn: true,
    ready: (page) => page.getByText(fixtureName, { exact: true }),
    blockingRules: ['empty-table-header'],
    verifyControls: verifyWorkflowSelection,
  },
]

/**
 * 处理测试页面发起的请求并返回本地合成响应。
 * @param route 拦截到的路由请求
 * @param unexpected 未预期请求记录列表
 */
async function respond(route: Route, unexpected: string[]): Promise<void> {
  const request = route.request()
  const url = new URL(request.url())
  const method = request.method()
  if (url.origin === previewOrigin && method === 'GET') {
    if (url.pathname.startsWith('/ai/')) return await route.continue()
    const data = responses.get(url.pathname)
    if (data !== undefined) {
      return await route.fulfill({
        json: { code: 0, message: 'fixture', trace_id: 'fixture', data },
      })
    }
    if (url.pathname === '/api/v1/assistant/capabilities') {
      return await route.fulfill({ status: 503 })
    }
  }
  unexpected.push(`${method} ${url.origin}${url.pathname}`)
  await route.abort('blockedbyclient')
}

/**
 * 为页面注入合成路由夹具、主题与登录态。
 * @param page 浏览器页面对象
 * @param theme 初始主题标识
 * @param signedIn 是否注入已登录身份
 * @param extraPermissions 额外授予的权限列表
 * @param basePermissions 基础权限列表
 */
export async function useRouteFixtures(
  page: Page,
  theme: string,
  signedIn: boolean,
  extraPermissions: readonly string[] = [],
  basePermissions: readonly string[] = permissions,
): Promise<string[]> {
  const unexpected: string[] = []
  const context = page.context()
  await context.route('**/*', (route) => respond(route, unexpected))
  await context.routeWebSocket('**/*', (socket) => socket.close())
  const granted = [...basePermissions, ...extraPermissions]
  const identity = { ...user, permissions: granted, role_permissions: granted }
  if (signedIn && extraPermissions.length) {
    await context.route(`${previewOrigin}/api/v1/auth/users/me`, (route) =>
      route.fulfill({
        json: {
          code: 0,
          message: 'fixture',
          trace_id: 'fixture',
          data: identity,
        },
      }),
    )
  }
  await page.addInitScript(
    ({ themeId, identity }) => {
      localStorage.setItem('dt.theme', themeId)
      if (identity) {
        localStorage.setItem('dt.auth.access_token', 'fixture')
        localStorage.setItem('dt.auth.user', JSON.stringify(identity))
      }
    },
    { themeId: theme, identity: signedIn ? identity : undefined },
  )
  return unexpected
}
