/**
 * @fileoverview 2D 孪生素材引用解析注入槽，分别管理图标与底图地址解析。
 */

/** 图标与底图素材地址解析端口。 */
export interface Twin2dAssetPorts {
  /** 解析图标素材引用为可访问地址。 */
  resolveIcon: (assetRef: string) => string
  /** 解析底图素材引用为可访问地址。 */
  resolveImage: (assetRef: string) => string
}

// 未注入时的空解析实现
const NOT_CONFIGURED: Twin2dAssetPorts = {
  resolveIcon: () => '',
  resolveImage: () => '',
}

let ports: Twin2dAssetPorts = NOT_CONFIGURED

/**
 * 注入图标与底图素材地址解析器。
 * @param next 素材地址解析端口实现
 */
export function configureTwin2dAssets(next: Twin2dAssetPorts): void {
  ports = next
}

/** 重置素材地址解析器为未配置状态（仅用于测试清理）。 */
export function __resetTwin2dAssets(): void {
  ports = NOT_CONFIGURED
}

/** 查询素材地址解析器是否已完成注入。 */
export function twin2dAssetsConfigured(): boolean {
  return ports !== NOT_CONFIGURED
}

/**
 * 将图标素材引用解析为可访问地址。
 * @param assetRef 图标素材引用标识
 */
export function twin2dIconUrl(assetRef: string): string {
  return ports.resolveIcon(assetRef)
}

/**
 * 将底图素材引用解析为可访问地址。
 * @param assetRef 底图素材引用标识
 */
export function twin2dImageUrl(assetRef: string): string {
  return ports.resolveImage(assetRef)
}
