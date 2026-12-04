/** @fileoverview 无障碍扫描的关键页面与本地合成响应。 */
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

function onePage(items: readonly unknown[]) {
  return { items, total: items.length, page: 1, size: 20 }
}

const responses = new Map<string, unknown>([
  ['/api/v1/auth/users/me', user],
  ['/api/v1/platform/modeling-pipelines', onePage([pipeline])],
  ['/api/v1/platform/modeling-pipeline-folders', onePage([])],
])

interface ScanTarget {
  name: string
  path: string
  signedIn: boolean
  ready: (page: Page) => Locator
}

export const targets: readonly ScanTarget[] = [
  {
    name: '登录',
    path: '/ai/login',
    signedIn: false,
    ready: (page) => page.getByRole('heading', { name: '接入控制台' }),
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
  },
]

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

export async function useRouteFixtures(
  page: Page,
  theme: string,
  signedIn: boolean,
): Promise<string[]> {
  const unexpected: string[] = []
  const context = page.context()
  await context.route('**/*', (route) => respond(route, unexpected))
  await context.routeWebSocket('**/*', (socket) => socket.close())
  await page.addInitScript(
    ({ themeId, identity }) => {
      localStorage.setItem('dt.theme', themeId)
      if (identity) {
        localStorage.setItem('dt.auth.access_token', 'synthetic-a11y-fixture')
        localStorage.setItem('dt.auth.user', JSON.stringify(identity))
      }
    },
    { themeId: theme, identity: signedIn ? user : undefined },
  )
  return unexpected
}
