/** @fileoverview 个人资料权限卡片：角色与单独授予重叠权限码去重并标明来源。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import PermissionCard from '@/pages/Profile/components/PermissionCard.vue'

enableAutoUnmount(afterEach)

// 权限统计卡片测试样本
const STATS = [
  { key: 'total', label: '生效权限', value: 3 },
  { key: 'role', label: '角色权限', value: 2 },
  { key: 'direct', label: '单独授予', value: 2 },
]

/** 验证个人资料权限卡片的去重、来源标注与空态提示。 */
describe('PermissionCard', () => {
  /** 验证重叠权限码仅展示一次、直权置顶并标明双重来源。 */
  it('同时属于角色与单独授予的权限码只展示一次，并标注双重来源', () => {
    const wrapper = mount(PermissionCard, {
      props: {
        stats: STATS,
        roleName: '运维工程师',
        roleCodes: ['dataset:view', 'collect:view', 'dataset:view'],
        directCodes: ['collect:view', 'opcua:manage'],
      },
    })

    const tags = wrapper.findAll('[data-source]')
    expect(tags.map((t) => t.get('.font-mono').text())).toEqual([
      'collect:view',
      'opcua:manage',
      'dataset:view',
    ])
    expect(tags[0]?.attributes('data-source')).toBe('both')
    expect(tags[0]?.attributes('title')).toContain('角色权限与单独授予')
    expect(tags[1]?.attributes('data-source')).toBe('direct')
    expect(tags[2]?.attributes('data-source')).toBe('role')
  })

  /** 验证无任何权限码时展示空态提示。 */
  it('无任何权限码时给出空态提示', () => {
    const wrapper = mount(PermissionCard, {
      props: {
        stats: STATS,
        roleName: '访客',
        roleCodes: [],
        directCodes: [],
      },
    })
    expect(wrapper.text()).toContain('当前账号没有任何权限码')
  })

  /** 验证单独授予权限置顶高亮显示直权标识并支持按直权筛选。 */
  it('单独授予权限带有直权标识且支持仅看单独授予筛选', async () => {
    const wrapper = mount(PermissionCard, {
      props: {
        stats: STATS,
        roleName: '管理员',
        roleCodes: ['dataset:view', 'collect:view'],
        directCodes: ['collect:view', 'opcua:manage'],
        labels: { 'opcua:manage': '管理 OPC UA 服务端' },
      },
    })

    const directTags = wrapper.findAll(
      '[data-source="direct"], [data-source="both"]',
    )
    expect(directTags).toHaveLength(2)
    expect(directTags.every((tag) => tag.text().includes('直权'))).toBe(true)
    expect(wrapper.text()).toContain('管理 OPC UA 服务端')

    const onlyDirect = wrapper
      .findAll('button')
      .find((btn) => btn.text().includes('仅看单独授予'))
    expect(onlyDirect).toBeDefined()
    await onlyDirect?.trigger('click')

    const visibleTags = wrapper.findAll('[data-source]')
    expect(visibleTags).toHaveLength(2)
    expect(
      visibleTags.every((tag) => tag.attributes('data-source') !== 'role'),
    ).toBe(true)
  })
})
