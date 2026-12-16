/**
 * @fileoverview 宿主注入接缝：素材引用 `asset:<uuid>` → 可 fetch 的模型 URL。
 * ⚠ 本文件不许出现 three 的静态依赖——启动期代码只从这条深路径进来，
 * 走桶文件会把整个 three 拖进首屏 chunk（DASHBOARD_DESIGN §5.4）。
 */
import type { ModelVariant } from '@dt/contracts'

/**
 * 模型地址解析能力，由应用壳在启动期注入。
 * ⚠ 档位是**参数**不是引用的一部分：`asset:<uuid>` 的语法在服务端、前端与删除时
 * 的反查里各有一份实现，把档位塞进串里要同时改三处（ADR-0022）。
 */
export interface TwinModelHost {
  /** 素材引用 + 档位 → 可 fetch 的 URL；解析不出返回空串。 */
  resolveModelUrl(assetRef: string, variant: ModelVariant): string
  /** 素材引用 + 特效 id → 可 fetch 的特效包 URL；解析不出返回空串。 */
  resolveModelEffectUrl?: (assetRef: string, effectId: string) => string
  /** 已发布插件版本内文件 → 可 fetch 的 URL；解析不出返回空串。 */
  resolveEffectPluginFileUrl?: (
    pluginId: string,
    version: string,
    relPath: string,
  ) => string
  dracoDecoderPath?: string
  exportScene?: (
    stage: HTMLElement,
    layers: readonly HTMLElement[],
  ) => Promise<Blob>
}

// ⚠ 默认桩不臆造后端前缀：没注入宿主时要在界面上看得见「取不到」，而不是拿到一个必然 404 的地址
const NOT_CONFIGURED: TwinModelHost = { resolveModelUrl: () => '' }

let host: TwinModelHost = NOT_CONFIGURED

/**
 * 注入真实实现。
 * @param impl 应用壳侧的地址解析
 */
export function configureTwinModelHost(impl: TwinModelHost): void {
  host = impl
}

/** 复位到默认桩，供测试与组件展示隔离。 */
export function resetTwinModelHost(): void {
  host = NOT_CONFIGURED
}

/** 宿主提供的模型、信息牌与标签合成导出。 */
export function sceneExporter(): TwinModelHost['exportScene'] {
  return host.exportScene
}

/** 自托管解码器地址由应用壳提供，独立宿主缺省使用根路径。 */
export function resolveDracoDecoderPath(): string {
  return host.dracoDecoderPath ?? '/draco/'
}

/**
 * 解析模型地址；空引用与解析失败都返回空串。
 * @param assetRef `TwinModelRef.asset`，空串表示还没挑模型
 * @param variant 压缩档；不给按原件
 */
export function resolveTwinModelUrl(
  assetRef: string,
  variant: ModelVariant = 'original',
): string {
  const ref = assetRef.trim()
  return ref === '' ? '' : host.resolveModelUrl(ref, variant).trim()
}

/**
 * 解析模型特效包地址；空引用、空特效 id 或宿主未注入都返回空串。
 * @param assetRef `TwinModelRef.asset`
 * @param effectId `TwinModelEffect.effectId`
 */
export function resolveTwinModelEffectUrl(
  assetRef: string,
  effectId: string,
): string {
  const ref = assetRef.trim()
  const id = effectId.trim()
  if (ref === '' || id === '' || host.resolveModelEffectUrl === undefined)
    return ''
  return host.resolveModelEffectUrl(ref, id).trim()
}

/**
 * 解析已发布特效插件包内文件的取回地址。
 * @param pluginId 插件 UUID
 * @param version 插件版本号
 * @param relPath 包内相对路径
 */
export function resolveTwinEffectPluginFileUrl(
  pluginId: string,
  version: string,
  relPath: string,
): string {
  const id = pluginId.trim()
  const ver = version.trim()
  const rel = relPath.trim()
  if (
    id === '' ||
    ver === '' ||
    rel === '' ||
    host.resolveEffectPluginFileUrl === undefined
  ) {
    return ''
  }
  return host.resolveEffectPluginFileUrl(id, ver, rel).trim()
}
