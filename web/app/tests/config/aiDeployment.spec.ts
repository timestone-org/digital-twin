/** @fileoverview AI 功能开关对导航、路由与助手装配的交付契约。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// AI 功能相关路由路径
const AI_PATHS = [
  '/knowledge',
  '/knowledge/chat',
  '/system/models',
  '/system/assistant',
]

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

/** 按开关取值验证 AI 功能装配契约。 */
describe.each([
  { raw: 'true', isEnabled: true },
  { raw: 'false', isEnabled: false },
])('VITE_AI_ENABLED=$raw', ({ raw, isEnabled }) => {
  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('VITE_AI_ENABLED', raw)
  })

  /** 验证导航入口随开关显示并保留业务建模入口。 */
  it('导航按开关展示知识库与模型管理，保留业务建模入口', async () => {
    const { NAV_ITEMS } = await import('@/components/layout/navItems')
    const paths = NAV_ITEMS.flatMap((item) => item.children ?? [item]).map(
      (item) => item.to,
    )
    for (const path of AI_PATHS.slice(0, 3)) {
      expect(paths.includes(path), path).toBe(isEnabled)
    }
    expect(NAV_ITEMS.some((item) => item.key === 'knowledge')).toBe(isEnabled)
    expect(paths).toContain('/modeling/pipelines')
    expect(paths).toContain('/hvac/prediction-studio')
    expect(paths).not.toContain('/hvac/models')
    expect(paths).toContain('/reports')
  })

  /** 验证关闭开关后 AI 路由不可达而业务路由正常。 */
  it('关闭后的 AI 地址无法匹配业务页面，其他路由继续可用', async () => {
    const { router } = await import('@/router')
    try {
      const paths = router.getRoutes().map((route) => route.path)
      for (const path of AI_PATHS) {
        expect(paths.includes(path), path).toBe(isEnabled)
        if (!isEnabled) expect(router.resolve(path).name).toBe('not-found')
      }
      expect(router.resolve('/modeling/pipelines').name).toBe(
        'modeling-pipelines',
      )
      expect(router.resolve('/hvac/models').name).toBe('hvac-models')
    } finally {
      router.options.history.destroy()
    }
  })

  /** 验证助手交互接口仅在开关启用时安装。 */
  it('助手只在功能启用时安装交互口子', async () => {
    const { installAiAssistant } = await import('@/bootstrap/ai')
    const { aiPorts, isAiInstalled } = await import('@/features/ai/ports')
    installAiAssistant()
    expect(isAiInstalled()).toBe(isEnabled)
    expect(aiPorts() !== null).toBe(isEnabled)
  })
})

/** 验证禁用与启用 AI 时的专用配置校验策略。 */
it('无 AI 构建忽略知识库专用配置，完整部署仍严格校验', async () => {
  vi.stubEnv('VITE_AI_ENABLED', 'false')
  vi.stubEnv('VITE_KNOWLEDGE_CHAT_MAX_ACTIVE_LIVE_CARDS', 'invalid')
  expect((await import('@/config/app')).AI_ENABLED).toBe(false)
  vi.resetModules()
  vi.stubEnv('VITE_AI_ENABLED', 'true')
  await expect(import('@/config/app')).rejects.toThrow('必须是正整数')
})

/** 验证网关禁用标记优先于构建时开关。 */
it('网关禁用优先于完整前端，业务路由可用且助手未装配', async () => {
  const flag = document.createElement('meta')
  flag.name = 'dt-ai-enabled'
  flag.content = 'false'
  document.head.append(flag)
  try {
    vi.stubEnv('VITE_AI_ENABLED', 'true')
    const config = await import('@/config/app')
    expect(config.AI_ENABLED).toBe(false)
    const { routes, router } = await import('@/router')
    expect(routes.some((route) => route.path === '/system/models')).toBe(false)
    expect(router.resolve('/knowledge/chat').name).toBe('not-found')
    expect(router.resolve('/modeling/pipelines').name).toBe(
      'modeling-pipelines',
    )
    router.options.history.destroy()
    const { installAiAssistant } = await import('@/bootstrap/ai')
    installAiAssistant()
    expect((await import('@/features/ai/ports')).aiPorts()).toBeNull()
  } finally {
    flag.remove()
  }
})

/** 验证关闭 AI 后拦截 AI 请求并放行业务请求。 */
it('无 AI 时阻止普通、流式和字节请求访问 AI 接口，仍放行业务请求', async () => {
  vi.stubEnv('VITE_AI_ENABLED', 'false')
  const fetcher = vi.fn().mockResolvedValue(
    new Response(
      JSON.stringify({
        code: 0,
        message: 'ok',
        data: { items: [] },
        trace_id: 'test',
      }),
    ),
  )
  vi.stubGlobal('fetch', fetcher)
  try {
    const { requestData, requestBytes, openStream } =
      await import('@/api/client')
    for (const baseUrl of [
      '/api/v1/assistant',
      '/api/v1/knowledge',
      '/api/v1/ai',
    ]) {
      await expect(
        requestData('/capabilities', { baseUrl }),
      ).rejects.toMatchObject({ status: 404, code: 40003 })
      await expect(
        requestBytes('/download', { baseUrl }),
      ).rejects.toMatchObject({ status: 404 })
      await expect(
        openStream('/advance', { baseUrl }).next(),
      ).rejects.toMatchObject({ status: 404 })
    }
    const baseUrl = '/api/v1/platform'
    await expect(
      requestData('/llm-providers:probe', { baseUrl }),
    ).rejects.toMatchObject({ status: 404 })
    expect(fetcher).not.toHaveBeenCalled()
    await expect(
      requestData('/modeling-pipelines', { baseUrl }),
    ).resolves.toMatchObject({ items: [] })
    expect(fetcher).toHaveBeenCalledOnce()
  } finally {
    vi.unstubAllGlobals()
  }
})
