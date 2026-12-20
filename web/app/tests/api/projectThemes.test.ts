/**
 * @fileoverview 项目自定义主题接口路径与明暗档映射测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import * as client from '@/api/client'
import * as themes from '@/api/projectThemes'
import { toProjectTheme } from '@/api/projectThemesWire'

const PLATFORM_PREFIX = '/api/v1/platform' // 平台服务接口前缀
const TOKENS = { accent: { primary: '#3b82f6' } } // 测试用主题令牌

let requestMock: ReturnType<typeof vi.fn<typeof client.request>>

beforeEach(() => {
  requestMock = vi.fn<typeof client.request>().mockResolvedValue({
    id: 'th1',
    name: '深蓝',
    mode: 'dark',
    tokens: TOKENS,
  })
  vi.spyOn(client, 'request').mockImplementation(requestMock)
  vi.spyOn(client, 'requestData').mockImplementation(requestMock)
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 获取最近一次模拟请求的路径与参数对象。 */
function call(): [string, Record<string, unknown>] {
  const args = requestMock.mock.calls.at(-1)
  return [args?.[0] as string, (args?.[1] ?? {}) as Record<string, unknown>]
}

/** 主题线形数据映射测试。 */
describe('线形映射', () => {
  /** 验证合法主题字段与明暗档原样保留。 */
  it('四个字段原样带过来，明暗档窄化成闭合集合里的值', () => {
    expect(
      toProjectTheme({ id: 'th1', name: '深蓝', mode: 'dark', tokens: TOKENS }),
    ).toEqual({ id: 'th1', name: '深蓝', mode: 'dark', tokens: TOKENS })
  })

  /** 验证遇到未知明暗档时抛出传输错误。 */
  it('认不出的明暗档当场抛', () => {
    expect(() =>
      toProjectTheme({ id: 'th1', name: '深蓝', mode: 'darkk', tokens: {} }),
    ).toThrow(client.TransportError)
  })

  /** 验证令牌字段非对象时规范化为空对象。 */
  it('token 不是对象时给空对象，由主题引擎回退到内置默认', () => {
    expect(
      toProjectTheme({ id: 'th1', name: '深蓝', mode: 'light', tokens: null })
        .tokens,
    ).toEqual({})
  })
})

/** 项目主题增删改查接口测试。 */
describe('增删改查', () => {
  /** 验证列表接口挂载在项目子资源并使用平台前缀。 */
  it('列表是项目下的子资源，打在 platform 前缀上', async () => {
    requestMock.mockResolvedValueOnce([
      { id: 'th1', name: '深蓝', mode: 'dark', tokens: TOKENS },
    ])
    const list = await themes.listProjectThemes('p1')
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects/p1/themes')
    expect(options.baseUrl).toBe(PLATFORM_PREFIX)
    expect(list).toHaveLength(1)
  })

  /** 验证创建主题使用 POST 方法并携带幂等键。 */
  it('新建走 POST 并带幂等键', async () => {
    await themes.createProjectTheme(
      'p1',
      { name: '深蓝', mode: 'dark', tokens: TOKENS },
      'key-1',
    )
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects/p1/themes')
    expect(options.method).toBe('POST')
    expect(options.body).toEqual({ name: '深蓝', mode: 'dark', tokens: TOKENS })
    expect(options.headers).toEqual({ 'Idempotency-Key': 'key-1' })
  })

  /** 验证局部更新主题仅发送传入字段。 */
  it('改只发给了的那几项', async () => {
    await themes.updateProjectTheme('p1', 'th1', { name: '改过' })
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects/p1/themes/th1')
    expect(options.method).toBe('PATCH')
    expect(options.body).toEqual({ name: '改过' })
  })

  /** 验证替换令牌时完整提交令牌对象。 */
  it('整份替换 token 时把整组发过去，不做逐键合并', async () => {
    await themes.updateProjectTheme('p1', 'th1', {
      mode: 'light',
      tokens: TOKENS,
    })

    expect(call()[1].body).toEqual({ mode: 'light', tokens: TOKENS })
  })

  /** 验证删除主题使用 DELETE 方法。 */
  it('删除走 DELETE', async () => {
    await themes.deleteProjectTheme('p1', 'th1')
    const [path, options] = call()

    expect(path).toBe('/dashboard-projects/p1/themes/th1')
    expect(options.method).toBe('DELETE')
  })
})

/** 主题错误码常量测试。 */
describe('错误码', () => {
  /** 验证主题不存在错误码取值。 */
  it('主题不存在有自己的码，按码分支不按文案', () => {
    expect(themes.THEME_NOT_FOUND_CODE).toBe(41019)
  })
})
