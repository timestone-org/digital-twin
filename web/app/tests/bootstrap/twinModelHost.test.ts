/** @fileoverview 三维模型宿主启动装配与部署前缀解析测试。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  resetTwinModelHost,
  resolveDracoDecoderPath,
  resolveTwinEffectPluginFileUrl,
  resolveTwinModelUrl,
} from '@dt/three-core/host'
import { installTwinModelHost } from '@/bootstrap/twinModelHost'

afterEach(() => {
  resetTwinModelHost()
  vi.unstubAllEnvs()
})

/** 模型宿主启动装配测试。 */
describe('模型宿主启动装配', () => {
  /** 验证解码器路径跟随部署前缀配置。 */
  it.each(['/ai/', '/'])('解码器跟随 %s 部署前缀', (base) => {
    vi.stubEnv('BASE_URL', base)
    installTwinModelHost()
    expect(resolveDracoDecoderPath()).toBe(`${base}draco/`)
  })

  /** 验证装配解码器时保留模型与插件文件地址解析能力。 */
  it('装配解码器时保留原有模型地址解析与插件文件解析', () => {
    installTwinModelHost()
    expect(
      resolveTwinModelUrl('asset:0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8'),
    ).toContain('0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8')
    expect(
      resolveTwinEffectPluginFileUrl(
        '0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8',
        '1.0.0',
        'shaders/liquid.frag.glsl',
      ),
    ).toContain(
      'effect-plugins/0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8/1.0.0/shaders/liquid.frag.glsl',
    )
  })
})
