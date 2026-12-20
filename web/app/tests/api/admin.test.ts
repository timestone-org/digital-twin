/** @fileoverview 验证管理面用户、角色与路由规则接口的请求路径、方法与载荷。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as admin from '@/api/admin'
import * as client from '@/api/client'

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi
    .fn<typeof client.request>()
    .mockResolvedValue({ items: [], page: 1, size: 20, total: 0 })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次发起请求的路径与选项。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 用户管理接口契约。 */
describe('用户接口', () => {
  /** 验证用户列表接口传递筛选与分页参数。 */
  it('列表带筛选与分页', async () => {
    await admin.listUsers({ q: 'a', size: 50, is_active: true })
    const [path, options] = call()
    expect(path).toBe('/users')
    expect(options.query).toEqual({ q: 'a', size: 50, is_active: true })
  })

  /** 验证获取单个用户详情的请求路径。 */
  it('详情按 id 取', async () => {
    await admin.getUser('u1')
    expect(call()[0]).toBe('/users/u1')
  })

  /** 验证创建用户使用新增接口及 POST 方法。 */
  it('建号用 POST /users', async () => {
    await admin.createUser({
      username: 'bob',
      email: 'b@e.com',
      password: 'Passw0rd12',
      role_id: 'r1',
    })
    const [path, options] = call()
    expect(path).toBe('/users')
    expect(options.method).toBe('POST')
  })

  /** 验证更新用户资料使用 PATCH 方法。 */
  it('改资料用 PATCH', async () => {
    await admin.updateUser('u1', { full_name: '张三' })
    const [path, options] = call()
    expect(path).toBe('/users/u1')
    expect(options.method).toBe('PATCH')
  })

  /** 验证删除用户使用 DELETE 方法。 */
  it('删除用 DELETE', async () => {
    await admin.deleteUser('u1')
    expect(call()[1].method).toBe('DELETE')
  })

  /** 验证启用与停用用户分别调用对应动作端点。 */
  it.each([
    [true, '/users/u1:activate'],
    [false, '/users/u1:deactivate'],
  ])('启停走动作端点 %s', async (active, expected) => {
    await admin.setUserActive('u1', active)
    const [path, options] = call()
    expect(path).toBe(expected)
    expect(options.method).toBe('POST')
  })

  /** 验证重置密码调用动作端点并携带新密码。 */
  it('重置密码走动作端点', async () => {
    await admin.resetUserPassword('u1', 'New123456789')
    const [path, options] = call()
    expect(path).toBe('/users/u1:reset-password')
    expect(options.body).toEqual({ new_password: 'New123456789' })
  })

  /** 验证改派角色调用动作端点并携带目标角色。 */
  it('改派角色走动作端点', async () => {
    await admin.assignRole('u1', 'r2')
    const [path, options] = call()
    expect(path).toBe('/users/u1:assign-role')
    expect(options.body).toEqual({ role_id: 'r2' })
  })

  /** 验证设置直授权限以 PUT 方式覆盖权限子资源。 */
  it('写直权是 PUT 子资源（覆盖语义）', async () => {
    await admin.setDirectPermissions('u1', ['user:view'])
    const [path, options] = call()
    expect(path).toBe('/users/u1/permissions')
    expect(options.method).toBe('PUT')
    expect(options.body).toEqual({ codes: ['user:view'] })
  })
})

/** 角色管理接口契约。 */
describe('角色接口', () => {
  /** 验证角色列表请求路径。 */
  it('列表', async () => {
    await admin.listRoles({ size: 100 })
    expect(call()[0]).toBe('/roles')
  })

  /** 验证创建角色使用 POST 方法。 */
  it('建角色', async () => {
    await admin.createRole({ name: 'ops', codes: [] })
    const [path, options] = call()
    expect(path).toBe('/roles')
    expect(options.method).toBe('POST')
  })

  /** 验证更新角色使用 PATCH 方法。 */
  it('改角色', async () => {
    await admin.updateRole('r1', { description: 'x' })
    expect(call()[1].method).toBe('PATCH')
  })

  /** 验证设置角色权限使用 PUT 方法访问子资源。 */
  it('设权限是 PUT 子资源', async () => {
    await admin.setRolePermissions('r1', ['user:view'])
    const [path, options] = call()
    expect(path).toBe('/roles/r1/permissions')
    expect(options.method).toBe('PUT')
  })

  /** 验证删除角色使用 DELETE 方法。 */
  it('删角色', async () => {
    await admin.deleteRole('r1')
    expect(call()[1].method).toBe('DELETE')
  })
})

/** 路由规则管理接口契约。 */
describe('路由规则接口', () => {
  const payload = {
    path_pattern: '/api/v1/x',
    http_method: 'GET' as const,
    permission_codes: [],
    match_mode: 'all' as const,
    priority: 100,
    is_enabled: true,
  }

  /** 验证路由规则列表接口传递筛选参数。 */
  it('列表带筛选', async () => {
    await admin.listRouteRules({ q: 'auth', is_enabled: true })
    const [path, options] = call()
    expect(path).toBe('/route-rules')
    expect(options.query).toEqual({ q: 'auth', is_enabled: true })
  })

  /** 验证新增路由规则使用 POST 方法。 */
  it('新增', async () => {
    await admin.createRouteRule(payload)
    const [path, options] = call()
    expect(path).toBe('/route-rules')
    expect(options.method).toBe('POST')
  })

  /** 验证修改路由规则使用 PATCH 方法访问目标资源。 */
  it('修改', async () => {
    await admin.updateRouteRule('x1', { is_enabled: false })
    const [path, options] = call()
    expect(path).toBe('/route-rules/x1')
    expect(options.method).toBe('PATCH')
  })

  /** 验证删除路由规则使用 DELETE 方法。 */
  it('删除', async () => {
    await admin.deleteRouteRule('x1')
    expect(call()[1].method).toBe('DELETE')
  })
})
