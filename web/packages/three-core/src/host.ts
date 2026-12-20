/**
 * @fileoverview 模型与特效资源地址解析的宿主注入接缝，独立于渲染引擎供启动期引用。
 */
import type { ModelVariant } from '@dt/contracts'

/** 模型与特效资源地址解析及场景导出能力契约，由应用壳在启动期注入。 */
export interface TwinModelHost {
  /**
   * 解析指定素材引用和压缩档位的模型下载地址。
   * @param assetRef 素材引用标识
   * @param variant 模型压缩档位
   */
  resolveModelUrl(assetRef: string, variant: ModelVariant): string
  /** 解析素材引用和特效标识对应的特效包地址。 */
  resolveModelEffectUrl?: (assetRef: string, effectId: string) => string
  /** 解析已发布特效插件版本内的文件地址。 */
  resolveEffectPluginFileUrl?: (
    pluginId: string,
    version: string,
    relPath: string,
  ) => string
  /** 解码器资源根目录路径。 */
  dracoDecoderPath?: string
  /** 将场景舞台与叠加层合成为导出图像。 */
  exportScene?: (
    stage: HTMLElement,
    layers: readonly HTMLElement[],
  ) => Promise<Blob>
}

const NOT_CONFIGURED: TwinModelHost = { resolveModelUrl: () => '' } // 未注入宿主时的默认空解析实现

let host: TwinModelHost = NOT_CONFIGURED

/**
 * 注入应用壳提供的宿主实现。
 * @param impl 宿主地址解析与导出实现
 */
export function configureTwinModelHost(impl: TwinModelHost): void {
  host = impl
}

/** 将宿主实现复位为默认未配置状态。 */
export function resetTwinModelHost(): void {
  host = NOT_CONFIGURED
}

/** 获取宿主提供的场景合成导出函数。 */
export function sceneExporter(): TwinModelHost['exportScene'] {
  return host.exportScene
}

/** 获取 Draco 解码器目录路径，未配置时使用根路径。 */
export function resolveDracoDecoderPath(): string {
  return host.dracoDecoderPath ?? '/draco/'
}

/**
 * 解析模型下载地址，空引用或解析失败时返回空串。
 * @param assetRef 素材引用标识
 * @param variant 模型压缩档位
 */
export function resolveTwinModelUrl(
  assetRef: string,
  variant: ModelVariant = 'original',
): string {
  const ref = assetRef.trim()
  return ref === '' ? '' : host.resolveModelUrl(ref, variant).trim()
}

/**
 * 解析模型特效包地址，缺少参数或宿主未提供能力时返回空串。
 * @param assetRef 素材引用标识
 * @param effectId 模型特效标识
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
 * 解析已发布特效插件包内文件的访问地址。
 * @param pluginId 插件标识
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
