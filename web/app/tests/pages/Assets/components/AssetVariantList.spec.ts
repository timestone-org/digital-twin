/** @fileoverview 素材压缩档列表测试用例，覆盖失败原因合并、控制字符清理、体积占比与重压操作。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { AssetVariant } from '@/api/assets'
import AssetVariantList from '@/pages/Assets/components/AssetVariantList.vue'

/**
 * 构造失败状态的示例压缩档数据。
 * @param variant 压缩档标识
 * @param label 压缩档显示名称
 */
function failed(
  variant: 'high' | 'medium' | 'low',
  label: string,
): AssetVariant {
  return {
    variant,
    label,
    hint: '',
    status: 'failed',
    sizeBytes: null,
    checksum: null,
    error: 'Unexpected token \u0001g\u0000, "glTF" is not valid JSON',
  }
}

/** 验证压缩档列表的失败原因聚合与状态操作。 */
describe('AssetVariantList 的失败原因', () => {
  /** 验证相同失败原因合并展示并移除不可见字符。 */
  it('同一句原因合成一条，并点名是哪几档', () => {
    const wrapper = mount(AssetVariantList, {
      props: {
        variants: [
          failed('high', '高'),
          failed('medium', '中'),
          failed('low', '轻'),
        ],
        originalBytes: 100,
        canManage: false,
        isBusy: false,
      },
    })
    const notices = wrapper.findAll('.dt-notice')
    expect(notices).toHaveLength(1)
    expect(notices[0]?.text()).toContain('高、中、轻')
    const codes = Array.from(notices[0]?.text() ?? '').map(
      (char) => char.codePointAt(0) ?? 0,
    )
    expect(codes.every((code) => code >= 0x20)).toBe(true)
  })

  /** 验证就绪档体积占比、压缩中提示与重压事件派发。 */
  it('展示就绪压缩档体积占比、压缩中提示与重压动作', async () => {
    const wrapper = mount(AssetVariantList, {
      props: {
        variants: [
          {
            variant: 'high',
            label: '高档',
            hint: '清晰',
            status: 'ready',
            sizeBytes: 500,
            checksum: 'abc',
            error: '',
          },
          {
            variant: 'low',
            label: '低档',
            hint: '轻量',
            status: 'pending',
            sizeBytes: null,
            checksum: null,
            error: '',
          },
        ],
        originalBytes: 1000,
        canManage: true,
        isBusy: false,
      },
    })
    expect(wrapper.text()).toContain('50%')
    expect(wrapper.text()).toContain('压缩中…')
    expect(wrapper.text()).toContain('正在后台压缩')
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('recompress')).toEqual([[]])
    wrapper.unmount()
  })
})
