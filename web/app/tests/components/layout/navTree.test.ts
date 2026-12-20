/** @fileoverview 导航树权限过滤、路径激活与分组高亮判定测试。 */
import { describe, expect, it } from 'vitest'

import type { NavItem } from '@/components/layout/navItems'
import {
  activeChildKey,
  isGroupActive,
  isPathActive,
  visibleNavItems,
} from '@/components/layout/navTree'

const HOME: NavItem = { key: 'home', label: '工作台', icon: 'home', to: '/' } // 示例工作台导航项

// 示例系统管理导航分组
const SYSTEM: NavItem = {
  key: 'system',
  label: '系统管理',
  icon: 'settings',
  children: [
    {
      key: 'users',
      label: '用户管理',
      icon: 'users',
      to: '/system/users',
      permission: ['user:view'],
    },
    {
      key: 'rules',
      label: '路由规则',
      icon: 'route',
      to: '/system/route-rules',
      permission: ['route-rule:view'],
    },
  ],
}

const TREE: readonly NavItem[] = [HOME, SYSTEM] // 示例完整导航树

/**
 * 构造按任意权限匹配放行的判定函数。
 * @param codes 当前拥有的权限码列表
 */
function holder(codes: readonly string[]) {
  return (required: readonly string[]) =>
    required.some((code) => codes.includes(code))
}

/** 导航项按权限过滤逻辑测试。 */
describe('visibleNavItems', () => {
  /** 验证无权限限制的导航项对所有用户可见。 */
  it('不带权限码的项人人可见', () => {
    expect(visibleNavItems(TREE, holder([])).map((item) => item.key)).toEqual([
      'home',
    ])
  })

  /** 验证分组仅保留具备权限的子导航项。 */
  it('分组里只留下持有权限的子项', () => {
    const system = visibleNavItems(TREE, holder(['user:view']))[1]
    expect(system?.children?.map((child) => child.key)).toEqual(['users'])
  })

  /** 验证无可见子项时整组被过滤隐藏。 */
  it('一个子项都不剩时整组隐藏，而不是留一个空壳', () => {
    const keys = visibleNavItems(TREE, holder([])).map((item) => item.key)
    expect(keys).not.toContain('system')
  })

  /** 验证数组形式权限码按任一命中规则放行。 */
  it('数组语义是「任一即可」——只持其中一个码也看得见', () => {
    const group: NavItem = {
      key: 'system',
      label: '系统管理',
      icon: 'settings',
      children: [
        {
          key: 'permissions',
          label: '权限目录',
          icon: 'key-round',
          to: '/system/permissions',
          permission: ['user:view', 'role:manage'],
        },
      ],
    }
    expect(
      visibleNavItems([group], holder(['role:manage']))[0]?.children,
    ).toHaveLength(1)
  })

  /** 验证过滤过程不修改原始导航清单对象。 */
  it('不改原清单——收敛出来的是新对象', () => {
    visibleNavItems(TREE, holder(['user:view']))
    expect(SYSTEM.children).toHaveLength(2)
  })
})

/** 导航路径激活匹配逻辑测试。 */
describe('isPathActive', () => {
  /** 验证根路径仅在精确匹配时判定为激活。 */
  it("'/' 只精确匹配，否则每一页都会把工作台点亮", () => {
    expect(isPathActive('/', '/')).toBe(true)
    expect(isPathActive('/system/users', '/')).toBe(false)
  })

  /** 验证非根路径按子路由前缀判定激活。 */
  it('其余目标按前缀匹配，子路由也算在当前页上', () => {
    expect(isPathActive('/system/users/u1', '/system/users')).toBe(true)
    expect(isPathActive('/system/roles', '/system/users')).toBe(false)
  })

  /** 验证缺少目标路径的分组项不判定为激活。 */
  it('分组项没有目标，一律不算活跃', () => {
    expect(isPathActive('/system/users', undefined)).toBe(false)
    expect(isPathActive('/system/users', '')).toBe(false)
  })

  /** 验证前缀匹配仅认可完整的路径段边界。 */
  it('前缀只认整段路径，/knowledgebase 不算落在 /knowledge 上', () => {
    expect(isPathActive('/knowledgebase', '/knowledge')).toBe(false)
    expect(isPathActive('/knowledge', '/knowledge')).toBe(true)
  })
})

// 子项路径存在前缀关系的示例导航分组
const KNOWLEDGE: NavItem = {
  key: 'knowledge',
  label: '知识库',
  icon: 'search',
  children: [
    {
      key: 'manage',
      label: '知识库管理',
      icon: 'folder-open',
      to: '/knowledge',
    },
    {
      key: 'chat',
      label: '知识库对话',
      icon: 'sparkles',
      to: '/knowledge/chat',
    },
  ],
}

/** 激活子项键名判定逻辑测试。 */
describe('activeChildKey', () => {
  /** 验证子项路径互为前缀时选择最长匹配项。 */
  it('子项互为前缀时只点亮匹配最长的那一个', () => {
    expect(activeChildKey('/knowledge/chat', KNOWLEDGE)).toBe('chat')
    expect(activeChildKey('/knowledge', KNOWLEDGE)).toBe('manage')
  })

  /** 验证无匹配子项时返回空值。 */
  it('没有子项命中时是 null', () => {
    expect(activeChildKey('/profile', KNOWLEDGE)).toBeNull()
    expect(activeChildKey('/knowledge', HOME)).toBeNull()
  })
})

/** 分组激活状态判定逻辑测试。 */
describe('isGroupActive', () => {
  /** 验证任一子项匹配时整组判定为激活。 */
  it('任一子项命中即整组活跃', () => {
    expect(isGroupActive('/system/users', SYSTEM)).toBe(true)
    expect(isGroupActive('/profile', SYSTEM)).toBe(false)
  })

  /** 验证无子项的节点不被判定为激活分组。 */
  it('没有子项的项不是分组', () => {
    expect(isGroupActive('/', HOME)).toBe(false)
  })
})
