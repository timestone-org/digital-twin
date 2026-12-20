/** @fileoverview 权限目录卡片组件的呈现测试。 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { PermissionItem } from '@dt/contracts'

import PermissionCard from '@/pages/System/Permissions/components/PermissionCard.vue'

/**
 * 构造权限条目测试数据。
 * @param over 需要覆盖的字段
 */
function item(over: Partial<PermissionItem> = {}): PermissionItem {
  return {
    id: 'p1',
    code: 'user:grant',
    name: '授予权限',
    description: '给角色或用户写权限码',
    group_code: 'user',
    group_label: '用户与角色',
    sort_order: 10,
    kind: 'admin',
    is_builtin: true,
    ...over,
  }
}

/**
 * 挂载权限卡片组件。
 * @param over 需要覆盖的权限字段
 * @param held 是否已持有该权限
 */
function render(over: Partial<PermissionItem> = {}, held = false) {
  return mount(PermissionCard, { props: { item: item(over), held } })
}

/** 测试权限卡片组件呈现内容。 */
describe('PermissionCard', () => {
  /** 验证卡片根节点使用专属样式类名。 */
  it('卡片的根节点就是这一页的专属卡', () => {
    expect(render().find('.permission-card').exists()).toBe(true)
  })

  /** 验证名称展示为标题且权限码展示为副标识。 */
  it('名称当标题、码当副标识：同组的码前缀相同，拿名称才扫得动', () => {
    const wrapper = render()
    expect(wrapper.find('h3').text()).toBe('授予权限')
    expect(wrapper.find('code').text()).toBe('user:grant')
  })

  /** 验证卡片同时展示权限档位与来历标签。 */
  it('档位与来历各出一枚标', () => {
    const wrapper = render()
    expect(wrapper.text()).toContain('高危')
    expect(wrapper.text()).toContain('内置')
  })

  /** 验证持有状态展示持有标签且不展示未持有文案。 */
  it('持有时给一枚可扫读的标，且不再说未持有', () => {
    const text = render({}, true).text()
    expect(text).toContain('持有')
    expect(text).not.toContain('未持有')
  })

  /** 验证未持有状态展示明确文字标识。 */
  it('未持有也要有文字，不靠颜色单通道', () => {
    expect(render({}, false).text()).toContain('未持有')
  })

  /** 验证缺少说明时渲染占位字符以保持卡片高度一致。 */
  it('没有说明也渲染一行占位，卡不会因此缩一截', () => {
    const wrapper = render({ description: null })
    expect(wrapper.text()).toContain('—')
  })

  /** 验证自建权限显式展示自建标签。 */
  it('自建码显式标出来：它不被任何端点消费', () => {
    expect(render({ is_builtin: false }).text()).toContain('自建')
  })

  /** 验证名称与权限码各自附带完整文本提示属性。 */
  it('名称与码各自挂全文提示，截断了也查得到', () => {
    const wrapper = render()
    expect(wrapper.find('h3').attributes('title')).toBe('授予权限')
    expect(wrapper.find('p').attributes('title')).toBe('user:grant')
  })
})
