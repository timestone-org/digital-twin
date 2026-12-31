/** @fileoverview AI 功能开关的默认值、合法配置与非法配置拒绝。 */
import { afterEach, expect, it, vi } from 'vitest'
import {
  isAiApiPath,
  isAiPageEnabled,
  parseAiEnabled,
} from '@/config/aiFeatures'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

/** 验证未配置开关时默认启用 AI 功能。 */
it('缺省保留 AI 功能', () => {
  expect(parseAiEnabled(undefined)).toBe(true)
})

/** 验证解析合法的布尔文本配置。 */
it.each([
  { raw: 'true', expected: true },
  { raw: 'false', expected: false },
])('接受明确的布尔文本 $raw', ({ raw, expected }) => {
  expect(parseAiEnabled(raw)).toBe(expected)
})

/** 验证拒绝非布尔文本及其他非法配置。 */
it.each(['', 'TRUE', 'False', ' true', 'false ', '0', '1', null, true, 0])(
  '拒绝非法配置 %s',
  (raw) => {
    expect(() => parseAiEnabled(raw)).toThrow('必须是 true 或 false')
  },
)

/** 验证应用配置正确读取开关环境变量。 */
it.each(['true', 'false'])('应用配置读取开关 %s', async (raw) => {
  vi.stubEnv('VITE_AI_ENABLED', raw)
  const config = await import('@/config/app')
  expect(config.AI_ENABLED).toBe(raw === 'true')
})

/** 验证关闭 AI 后保留非 AI 页面及分组导航。 */
it('关闭 AI 后保留非 AI 页面和无目标的导航分组', () => {
  expect(isAiPageEnabled('/modeling/pipelines', false)).toBe(true)
  expect(isAiPageEnabled(undefined, false)).toBe(true)
})

/** 验证关闭 AI 后排除 AI 子路径并保留近似前缀路径。 */
it('无 AI 版排除整个 AI 子路径且保留近似前缀', () => {
  for (const path of [
    '/knowledge/documents/1',
    '/system/models/new',
    '/system/assistant/',
    '/assistant/workflow',
    '/ai/tools',
  ]) {
    expect(isAiPageEnabled(path, false), path).toBe(false)
    expect(isAiPageEnabled(path, true), path).toBe(true)
  }
  for (const path of [
    '/knowledge-base',
    '/system/models-archive',
    '/air-condition',
    '/modeling/pipelines',
  ]) {
    expect(isAiPageEnabled(path, false), path).toBe(true)
  }
})

/** 验证 AI 接口路径判定与无 AI 网关禁用清单对齐。 */
it('isAiApiPath 匹配点位嵌入接口及其变体并放行非 AI 接口', () => {
  for (const path of [
    '/api/v1/platform/llm-point-embeddings',
    '/api/v1/platform/llm-point-embeddings:rebuild',
    '/api/v1/platform/llm-point-embeddings?mode=full',
    '/api/v1/platform/llm-providers',
    '/api/v1/platform/llm-provider-kinds',
    '/api/v1/platform/llm-purposes/assistant.chat',
  ]) {
    expect(isAiApiPath(path), path).toBe(true)
  }
  for (const path of [
    '/api/v1/platform/llm-point-embeddings-other',
    '/api/v1/platform/modeling-pipelines',
    '/api/v1/platform/collect/points',
  ]) {
    expect(isAiApiPath(path), path).toBe(false)
  }
})
