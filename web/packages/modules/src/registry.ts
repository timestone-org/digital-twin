/**
 * @fileoverview 模块注册中心，提供模块清单的运行期注册、查询、列举与重置能力。
 */
import type { ModuleManifest } from '@dt/contracts'

/** 注册期告警的接收端。 */
export type ModuleWarn = (message: string) => void

/** 默认的静默告警接收端。 */
const DISCARD: ModuleWarn = () => undefined

const registry = new Map<string, ModuleManifest>()
let warn: ModuleWarn = DISCARD

/**
 * 设置注册期告警的接收端；未设置时保持静默。
 * @param sink 接收告警文本的回调函数
 */
export function setModuleWarn(sink: ModuleWarn): void {
  warn = sink
}

/**
 * 注册模块清单；同一清单对象重复注册时静默跳过，不同清单覆盖同一类型时发出告警并以后者为准。
 * @param manifest 待注册的模块清单
 */
export function registerModule(manifest: ModuleManifest): void {
  const type = typeof manifest.type === 'string' ? manifest.type.trim() : ''
  if (type === '') {
    throw new Error('模块清单必须有 type')
  }
  const existing = registry.get(type)
  if (existing !== undefined && existing !== manifest) {
    warn(`模块类型 ${type} 被重复注册，后注册的清单生效`)
  }
  registry.set(type, manifest)
}

/**
 * 按类型标识获取模块清单；未注册时返回 undefined。
 * @param type 模块类型标识
 */
export function getModule(type: string): ModuleManifest | undefined {
  return registry.get(type)
}

/** 返回全部已注册模块清单，按注册顺序排列。 */
export function listModules(): readonly ModuleManifest[] {
  return [...registry.values()]
}

/** 清空已注册模块并恢复静默告警接收端。 */
export function __resetModules(): void {
  registry.clear()
  warn = DISCARD
}

/**
 * 原样返回模块清单字面量，不产生注册副作用。
 * @param manifest 模块清单字面量
 */
export function defineModule(manifest: ModuleManifest): ModuleManifest {
  return manifest
}
