/** @fileoverview 应用级配置常量与各后端服务接口前缀。 */
import { parseLiveCardLimit } from './liveCardLimit'
import { isAiDeploymentEnabled } from './aiFeatures'

// 当前部署是否启用 AI 功能
export const AI_ENABLED = isAiDeploymentEnabled(import.meta.env.VITE_AI_ENABLED)

// 允许同时活跃的实时卡片上限
export const MAX_ACTIVE_LIVE_CARDS = parseLiveCardLimit(
  AI_ENABLED
    ? import.meta.env.VITE_KNOWLEDGE_CHAT_MAX_ACTIVE_LIVE_CARDS
    : undefined,
)

export const AUTH_BASE_URL = '/api/v1/auth' // 认证服务对外接口前缀

export const PLATFORM_BASE_URL = '/api/v1/platform' // 平台服务对外接口前缀

export const OPCUA_BASE_URL = '/api/v1/opcua' // OPC UA 服务对外接口前缀

export const ASSISTANT_BASE_URL = '/api/v1/assistant' // AI 助手服务对外接口前缀

export const KNOWLEDGE_BASE_URL = '/api/v1/knowledge' // 知识库服务对外接口前缀

export const ASSET_BASE_URL = '/oss/' // 素材资源访问与上传前缀

export const appConfig = {
  name: '数字孪生平台',
  shortName: 'DIGITAL TWIN',
  tagline: '实时感知 · 虚实映射',
} as const

export const REFRESH_SKEW_S = 60 // 访问令牌到期前提前刷新的余量（秒）

export const MAX_TIMEOUT_MS = 2 ** 31 - 1 // 单次定时器最大延时毫秒数

export const REQUEST_TIMEOUT_MS = 20_000 // 默认请求超时毫秒数

export const HIERARCHY_BASE_URL = '/api/v1/hierarchy' // 层级图项目服务对外接口前缀
