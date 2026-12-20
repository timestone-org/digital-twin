/**
 * @fileoverview 验证宿主模型地址解析接缝的默认行为、注入覆盖与复位契约。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  configureTwinModelHost,
  resetTwinModelHost,
  resolveTwinModelUrl,
} from '../src/host'

afterEach(() => {
  resetTwinModelHost()
})

/** 验证模型地址解析接缝在不同注入状态下的返回结果。 */
describe('模型地址解析接缝', () => {
  /** 验证未注入宿主时返回空字符串。 */
  it('没注入宿主时解析出空串', () => {
    expect(
      resolveTwinModelUrl('asset:0192f0aa-0000-7000-8000-000000000001'),
    ).toBe('')
  })

  /** 验证空引用和纯空白引用不会触发宿主解析回调。 */
  it('空引用与纯空白引用都不调用宿主', () => {
    const resolveModelUrl = vi.fn(() => '/models/x.glb')
    configureTwinModelHost({ resolveModelUrl })

    expect(resolveTwinModelUrl('')).toBe('')
    expect(resolveTwinModelUrl('   ')).toBe('')
    expect(resolveModelUrl).not.toHaveBeenCalled()
  })

  /** 验证注入宿主后返回去除首尾空白的解析地址。 */
  it('注入后按宿主的解析结果返回，并去掉两端空白', () => {
    configureTwinModelHost({ resolveModelUrl: (ref) => ` /assets/${ref}.glb ` })

    expect(resolveTwinModelUrl(' asset:abc ')).toBe('/assets/asset:abc.glb')
  })

  /** 验证宿主无法解析时保持返回空字符串。 */
  it('宿主解析不出时结果仍是空串', () => {
    configureTwinModelHost({ resolveModelUrl: () => '' })

    expect(resolveTwinModelUrl('asset:abc')).toBe('')
  })

  /** 验证复位后恢复为未注入时的默认行为。 */
  it('复位后回到默认桩', () => {
    configureTwinModelHost({ resolveModelUrl: () => '/models/x.glb' })
    resetTwinModelHost()

    expect(resolveTwinModelUrl('asset:abc')).toBe('')
  })
})
