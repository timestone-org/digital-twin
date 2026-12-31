/** @fileoverview 编辑器变换手柄模式在旋转与平移间回落规则的测试。 */
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { nextTick, ref } from 'vue'
import { describe, expect, it } from 'vitest'

import { useGizmoMode } from '@/pages/TwinEditor/scripts/useGizmoMode'
import {
  TWIN_SELECT_MODEL,
  type TwinSelection,
} from '@/pages/TwinEditor/scripts/types'

/**
 * 构造测试用孪生配置。
 * @param overrides 需要覆盖的配置字段
 */
function configOf(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({
    arrows: [{ id: 'r1' }],
    panels: [
      { id: 'fixed-1', billboard: 'fixed' },
      { id: 'face-1', billboard: 'face' },
    ],
    anchors: [{ id: 'a1' }],
    ...overrides,
  })
}

/**
 * 初始化手柄模式测试状态。
 * @param selection 初始选中对象
 */
function setup(selection: TwinSelection | null = null) {
  const current = ref<TwinSelection | null>(selection)
  const config = ref<TwinConfig | null>(configOf())
  const mode = useGizmoMode(
    () => current.value,
    () => config.value,
  )
  return { current, config, mode }
}

/** 测试旋转模式在不同选中与配置下的保留与回落。 */
describe('旋转档的去留', () => {
  /** 验证选中箭头时允许保持旋转模式。 */
  it('选中箭头时旋转档留得住', async () => {
    const { current, mode } = setup({ kind: 'arrows', id: 'r1' })
    mode.value = 'rotate'

    current.value = { kind: 'arrows', id: 'r1' }
    await nextTick()

    expect(mode.value).toBe('rotate')
  })

  /** 验证选中固定朝向信息牌时允许保持旋转模式。 */
  it('钉死朝向的信息牌旋转档留得住', async () => {
    const { current, mode } = setup()
    current.value = { kind: 'panels', id: 'fixed-1' }
    await nextTick()
    mode.value = 'rotate'

    current.value = { kind: 'panels', id: 'fixed-1' }
    await nextTick()

    expect(mode.value).toBe('rotate')
  })

  /** 验证切换至跟随相机信息牌时回落为平移模式。 */
  it('跟随相机的信息牌退回平移', async () => {
    const { current, mode } = setup({ kind: 'panels', id: 'fixed-1' })
    mode.value = 'rotate'

    current.value = { kind: 'panels', id: 'face-1' }
    await nextTick()

    expect(mode.value).toBe('translate')
  })

  /** 验证信息牌改为跟随相机时立即回落为平移模式。 */
  it('朝向档从钉死改走时当场退回平移', async () => {
    const { current, config, mode } = setup({ kind: 'panels', id: 'fixed-1' })
    mode.value = 'rotate'

    config.value = configOf({
      panels: [
        { id: 'fixed-1', billboard: 'face' },
        { id: 'face-1', billboard: 'face' },
      ],
    })
    await nextTick()

    expect(mode.value).toBe('translate')
    expect(current.value).toEqual({ kind: 'panels', id: 'fixed-1' })
  })

  /** 验证选中锚点或单例配置段时回落为平移模式。 */
  it('选中换成锚点或单例段时退回平移', async () => {
    const { current, mode } = setup({ kind: 'arrows', id: 'r1' })
    mode.value = 'rotate'

    current.value = { kind: 'anchors', id: 'a1' }
    await nextTick()
    expect(mode.value).toBe('translate')

    mode.value = 'rotate'
    current.value = TWIN_SELECT_MODEL
    await nextTick()
    expect(mode.value).toBe('translate')
  })
})
