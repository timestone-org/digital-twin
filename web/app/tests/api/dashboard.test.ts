/** @fileoverview 大屏组态接口的路径、前缀、幂等键与版本断言契约测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as dashboards from '@/api/dashboard'

const PLATFORM_PREFIX = '/api/v1/platform' // 平台服务接口前缀

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue({
    items: [],
    page: 1,
    size: 20,
    total: 0,
    id: 'db1',
    project_id: 'p1',
    name: '大屏',
    description: null,
    design_width: 1920,
    design_height: 1080,
    row_version: 1,
    schema_version: 1,
    is_public: false,
    node_count: 0,
    created_at: '',
    updated_at: '',
    theme_json: {},
    chrome_json: {},
    nodes: [],
    dashboard_id: 'db1',
    is_valid: true,
    issues: [],
  })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次请求的路径与配置。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 验证大屏接口前缀契约。 */
describe('前缀', () => {
  /** 验证读写请求均使用平台服务前缀。 */
  it('读与写都打在 platform 前缀上', async () => {
    await dashboards.listDashboards()
    expect(call()[1].baseUrl).toBe(PLATFORM_PREFIX)

    await dashboards.deleteDashboard('db1')
    expect(call()[1].baseUrl).toBe(PLATFORM_PREFIX)
  })
})

/** 验证大屏项目增删改查接口契约。 */
describe('项目', () => {
  /** 验证项目列表请求携带关键字与分页参数。 */
  it('列表带关键字与分页', async () => {
    await dashboards.listProjects({ q: '园区', page: 2, size: 50 })
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects')
    expect(options.query).toEqual({ q: '园区', page: 2, size: 50 })
  })

  /** 验证新建项目携带幂等键并将缺失描述显式置空。 */
  it('新建带幂等键，描述缺席时显式写 null', async () => {
    await dashboards.createProject({ name: '园区' }, 'key-1')
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({ name: '园区', description: null })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
  })

  /** 验证更新项目仅提交变更字段并携带幂等键。 */
  it('改名只发 name，没动的字段不出现在 body 里', async () => {
    await dashboards.updateProject('p1', { name: '新名' }, 'key-2')
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects/p1')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ name: '新名' })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-2' })
  })

  /** 验证显式传入空描述时按清空语义提交。 */
  it('描述给 null 是清空，会真的发出去', async () => {
    await dashboards.updateProject('p1', { description: null }, 'key-3')

    expect(call()[1].body).toEqual({ description: null })
  })

  /** 验证主题与品牌配置按接口字段名提交。 */
  it('主题与品牌转成 snake_case 落到 body 上', async () => {
    await dashboards.updateProject(
      'p1',
      { themeJson: { accent: '#0f0' }, brandJson: {} },
      'key-4',
    )

    expect(call()[1].body).toEqual({
      theme_json: { accent: '#0f0' },
      brand_json: {},
    })
  })

  /** 验证删除项目使用 DELETE 方法。 */
  it('删项目走 DELETE', async () => {
    await dashboards.deleteProject('p1')
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects/p1')
    expect(options.method).toBe('DELETE')
  })
})

/** 验证大屏资源增删改查接口契约。 */
describe('大屏', () => {
  /** 验证大屏列表按项目、关键字与页码过滤。 */
  it('列表按项目与关键字过滤', async () => {
    await dashboards.listDashboards({ projectId: 'p1', q: '总览', page: 1 })
    const [path, options] = call()

    expect(path).toBe('/dashboards')
    expect(options.query).toMatchObject({ project_id: 'p1', q: '总览' })
  })

  /** 验证获取大屏详情时透传取消信号。 */
  it('加载带取消信号，快速切屏时掐得掉在途请求', async () => {
    const controller = new AbortController()
    await dashboards.getDashboard('db1', controller.signal)
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1')
    expect(options.signal).toBe(controller.signal)
  })

  /** 验证未提供取消信号时不写入该字段。 */
  it('不给取消信号时不往请求里塞一个 undefined', async () => {
    await dashboards.getDashboard('db1')

    expect('signal' in call()[1]).toBe(false)
  })

  /** 验证新建大屏携带幂等键与设计尺寸。 */
  it('新建带幂等键与设计尺寸', async () => {
    await dashboards.createDashboard(
      { projectId: 'p1', name: '总览', designWidth: 2560, designHeight: 1440 },
      'key-2',
    )
    const [path, options] = call()

    expect(path).toBe('/dashboards')
    expect(options.body).toEqual({
      project_id: 'p1',
      name: '总览',
      description: null,
      design_width: 2560,
      design_height: 1440,
    })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-2' })
  })

  /** 验证未指定设计尺寸时省略尺寸字段。 */
  it('没给设计尺寸时不下发这两个键，服务端才用得上自己的缺省', async () => {
    await dashboards.createDashboard({ projectId: 'p1', name: '总览' })

    expect(call()[1].body).toEqual({
      project_id: 'p1',
      name: '总览',
      description: null,
    })
  })

  /** 验证更新大屏仅提交传入的元数据字段。 */
  it('改元数据只发给了的那几项', async () => {
    await dashboards.updateDashboard('db1', { name: '改过' }, 'key-3')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ name: '改过' })
  })

  /** 验证传入预期版本时随请求体下发。 */
  it('给了版本断言就发 expected_version', async () => {
    await dashboards.updateDashboard('db1', {
      name: '改过',
      expectedVersion: 7,
    })

    expect(call()[1].body).toEqual({ name: '改过', expected_version: 7 })
  })

  /** 验证大屏描述显式为空时原样提交。 */
  it('描述显式给 null 时也发出去——那是「清空描述」这个明确意思', async () => {
    await dashboards.updateDashboard('db1', { description: null })

    expect(call()[1].body).toEqual({ description: null })
  })

  /** 验证删除大屏使用 DELETE 方法。 */
  it('删除走 DELETE', async () => {
    await dashboards.deleteDashboard('db1')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1')
    expect(options.method).toBe('DELETE')
  })
})

/** 验证大屏整树替换、自检及冲突错误码契约。 */
describe('整树替换与自检', () => {
  /** 验证整树替换调用动作端点并携带版本断言与幂等键。 */
  it('动作端点带 `:replace-layout`，请求体里必有 expected_version', async () => {
    await dashboards.replaceLayout(
      'db1',
      { expectedVersion: 7, nodes: [] },
      'key-4',
    )
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1:replace-layout')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({ expected_version: 7, nodes: [] })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-4' })
  })

  /** 验证自检接口调用动作端点并映射返回报告。 */
  it('自检是动作端点，且只读不改', async () => {
    const report = await dashboards.validateDashboard('db1')
    const [path, options] = call()

    expect(path).toBe('/dashboards/db1:validate')
    expect(options.method).toBe('POST')
    expect(report).toEqual({ dashboardId: 'db1', isValid: true, issues: [] })
  })

  /** 验证版本冲突错误码常量取值。 */
  it('版本冲突的错误码按码分支，不按文案', () => {
    expect(dashboards.DASHBOARD_VERSION_CONFLICT_CODE).toBe(41007)
  })
})

/** 验证大屏主题与外观元数据的可选下发规则。 */
describe('元数据轴', () => {
  /** 验证主题与外观字段仅在显式传入时写入请求体。 */
  it('theme_json 与 chrome_json 只在显式给了时下发', async () => {
    await dashboards.updateDashboard('d1', { chromeJson: { card: {} } }, 'k1')
    const [, options] = call()
    expect(options.body).toEqual({ chrome_json: { card: {} } })

    await dashboards.updateDashboard(
      'd1',
      { themeJson: { accent: 'x' }, name: '新名' },
      'k2',
    )
    const [, second] = call()
    expect(second.body).toEqual({ theme_json: { accent: 'x' }, name: '新名' })
  })
})
