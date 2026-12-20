/** @fileoverview 权限档位标签与来历标签组件的呈现测试。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { PermissionKind } from '@dt/contracts'

import PermissionKindTag from '@/pages/System/Permissions/components/PermissionKindTag.vue'
import PermissionOriginTag from '@/pages/System/Permissions/components/PermissionOriginTag.vue'

// 各权限档位对应的显示文案
const LABELS: Record<PermissionKind, string> = {
  view: '查看',
  manage: '管理',
  operate: '操作',
  admin: '高危',
}

const KINDS: readonly PermissionKind[] = ['view', 'manage', 'operate', 'admin'] // 待验证的权限档位列表

/** 测试权限档位标签组件。 */
describe('PermissionKindTag', () => {
  /** 验证各权限档位显示对应文案。 */
  it.each(KINDS)('%s 档给出自己的文字', (kind) => {
    const wrapper = mount(PermissionKindTag, { props: { kind } })
    expect(wrapper.text()).toContain(LABELS[kind])
  })

  /** 验证各权限档位渲染图标元素。 */
  it.each(KINDS)('%s 档给出自己的图形，颜色不是唯一通道', (kind) => {
    const wrapper = mount(PermissionKindTag, { props: { kind } })
    expect(wrapper.find('svg').exists()).toBe(true)
  })

  /** 验证四个权限档位使用互不相同的样式色意。 */
  it('四档的色意互不相同', () => {
    const tints = KINDS.map((kind) =>
      mount(PermissionKindTag, { props: { kind } })
        .find('.dt-tag')
        .attributes('style'),
    )
    expect(new Set(tints).size).toBe(4)
  })

  /** 验证图标尺寸随标签尺寸属性变化。 */
  it('图标跟着标签尺寸走：sm 10px、md 12px', () => {
    const small = mount(PermissionKindTag, { props: { kind: 'view' } })
    const medium = mount(PermissionKindTag, {
      props: { kind: 'view', size: 'md' },
    })
    expect(small.find('svg').attributes('width')).toBe('10')
    expect(medium.find('svg').attributes('width')).toBe('12')
  })
})

/** 测试权限来历标签组件。 */
describe('PermissionOriginTag', () => {
  /** 验证内置权限展示内置标签与对应说明提示。 */
  it('内置码标「内置」并说明它由种子维护', () => {
    const wrapper = mount(PermissionOriginTag, { props: { isBuiltin: true } })
    expect(wrapper.text()).toContain('内置')
    expect(wrapper.find('.dt-tag').attributes('title')).toContain('系统维护')
  })

  /** 验证自建权限展示自建标签与对应说明提示。 */
  it('自建码标「自建」而不是留白：它不被任何端点消费', () => {
    const wrapper = mount(PermissionOriginTag, { props: { isBuiltin: false } })
    expect(wrapper.text()).toContain('自建')
    expect(wrapper.find('.dt-tag').attributes('title')).toContain(
      '不会自动关联',
    )
  })
})
