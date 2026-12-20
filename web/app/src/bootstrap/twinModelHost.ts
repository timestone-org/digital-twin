/** @fileoverview 模型资源地址与解码器部署路径的轻量启动装配。 */
import {
  effectPluginFileUrl,
  modelEffectUrl,
  modelVariantUrl,
} from '@dt/contracts'
import { configureTwinModelHost } from '@dt/three-core/host'

import { ASSET_BASE_URL } from '@/config/app'

/** 注册三维模型宿主所需的解码器路径、场景导出器与各类模型资源地址解析器。 */
export function installTwinModelHost(): void {
  configureTwinModelHost({
    dracoDecoderPath: `${import.meta.env.BASE_URL}draco/`,
    exportScene: async (stage, layers) => {
      const { exportTwinScene } =
        await import('@/features/dashboard/exportTwinScene')
      return exportTwinScene(stage, layers)
    },
    resolveModelUrl: (ref, variant) =>
      modelVariantUrl(ASSET_BASE_URL, ref, variant),
    resolveModelEffectUrl: (ref, effectId) =>
      modelEffectUrl(ASSET_BASE_URL, ref, effectId),
    resolveEffectPluginFileUrl: (pluginId, version, relPath) =>
      effectPluginFileUrl(ASSET_BASE_URL, pluginId, version, relPath),
  })
}
