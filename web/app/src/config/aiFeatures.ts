/** @fileoverview AI 功能开关校验与对应页面、接口路径的可用性判定。 */

// 受 AI 开关控制的页面路径前缀
const AI_PAGE_PATHS: readonly string[] = [
  '/ai',
  '/assistant',
  '/knowledge',
  '/system/models',
  '/system/assistant',
]

/**
 * 解析 AI 功能开关配置值，未配置时默认启用。
 * @param raw 构建配置中的功能开关值
 */
export function parseAiEnabled(raw: unknown): boolean {
  if (raw === undefined || raw === 'true') return true
  if (raw === 'false') return false
  throw new Error('VITE_AI_ENABLED 必须是 true 或 false')
}

/**
 * 判定指定页面路径在当前 AI 开关状态下是否可用。
 * @param path 应用内页面路径
 * @param isEnabled AI 功能开关状态
 */
export function isAiPageEnabled(
  path: string | undefined,
  isEnabled: boolean,
): boolean {
  return (
    isEnabled ||
    !AI_PAGE_PATHS.some((root) => path === root || path?.startsWith(`${root}/`))
  )
}

/**
 * 结合部署环境限制与构建开关判定 AI 功能是否启用。
 * @param raw 构建配置中的功能开关值
 */
export function isAiDeploymentEnabled(raw: unknown): boolean {
  const disabledByGateway =
    typeof document !== 'undefined' &&
    document.head.querySelector(
      'meta[name="dt-ai-enabled"][content="false"]',
    ) !== null
  return parseAiEnabled(raw) && !disabledByGateway
}

/**
 * 判定给定路径是否属于 AI 专属接口范围。
 * @param path 待判定的请求路径
 */
export function isAiApiPath(path: string): boolean {
  return (
    /^\/api\/v1\/(?:ai|assistant|knowledge)(?:[/:?]|$)/.test(path) ||
    /^\/api\/v1\/platform\/llm-(?:providers|provider-kinds|purposes|point-embeddings)(?:[/:?]|$)/.test(
      path,
    )
  )
}
