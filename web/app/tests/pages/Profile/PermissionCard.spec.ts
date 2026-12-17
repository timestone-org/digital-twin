/** @fileoverview 个人资料权限卡片：角色与单独授予重叠权限码去重并标明来源。 */
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import PermissionCard from '@/pages/Profile/components/PermissionCard.vue'

enableAutoUnmount(afterEach)

const STATS = [
  { key: 'total', label: '生效权限', value: 3 },
  { key: 'role', label: '角色权限', value: 2 },
  { key: 'direct', label: '单独授予', value: 2 },
]

describe('PermissionCard', () => {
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
    expect(tags.map((t) => t.text())).toEqual([
      'dataset:view',
      'collect:view',
      'opcua:manage',
    ])
    expect(tags[0]?.attributes('data-source')).toBe('role')
    expect(tags[1]?.attributes('data-source')).toBe('both')
    expect(tags[1]?.attributes('title')).toContain('角色权限与单独授予')
    expect(tags[2]?.attributes('data-source')).toBe('direct')
  })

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
})
