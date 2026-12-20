/** @fileoverview 验证 OPC UA 详情页分区组件、标签导航及树与详情栏的对外接口与路由契约。 */
import { describe, expect, it, vi } from 'vitest'

import AppTabNav from '@/components/layout/AppTabNav.vue'
import NodeExplorer from '@/pages/Tools/OpcuaServerDetail/components/NodeExplorer.vue'
import NodeTree from '@/pages/Tools/OpcuaServerDetail/components/NodeTree.vue'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import SessionsPanel from '@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'
import NodeDetailPanel from '@/pages/Tools/OpcuaServerDetail/components/NodeDetailPanel.vue'
import { router } from '@/router'
import type * as RealtimeChannel from '@/composables/useRealtimeChannel'

vi.mock('@/composables/useRealtimeChannel', async () => {
  const actual = await vi.importActual<typeof RealtimeChannel>(
    '@/composables/useRealtimeChannel',
  )
  const { fakeRealtimeChannel } = await import('@/testing/realtimeChannel')
  const channel = fakeRealtimeChannel()
  return { ...actual, useRealtimeChannel: () => channel }
})

/**
 * 读取组件对外声明的 props 或 emits 名称列表。
 * @param component 目标组件
 * @param field 要读取的接口字段名
 */
function faceNames(component: unknown, field: 'props' | 'emits'): string[] {
  if (typeof component !== 'object' || component === null) return []
  const face: unknown = Reflect.get(component, field)
  if (Array.isArray(face)) {
    return face.filter((name): name is string => typeof name === 'string')
  }
  if (typeof face === 'object' && face !== null) return Object.keys(face)
  return []
}

/**
 * 读取组件对外声明的 props 名称列表。
 * @param component 目标组件
 */
function propNames(component: unknown): string[] {
  return faceNames(component, 'props')
}

/**
 * 读取组件对外声明的 emits 名称列表。
 * @param component 目标组件
 */
function emitNames(component: unknown): string[] {
  return faceNames(component, 'emits')
}

// 详情页标签分区与对应组件清单
const SECTIONS = [
  ['地址空间', NodeExplorer],
  ['在线会话', SessionsPanel],
  ['接入安全', SecurityPanel],
] as const

/** 校验详情页三个分区接收统一的 instance 属性。 */
describe('详情页三个分区收同一个 prop', () => {
  /** 校验单个分区组件仅声明 instance 属性。 */
  it.each(SECTIONS)('%s 收 instance', (_label, component) => {
    expect(propNames(component)).toEqual(['instance'])
  })

  /** 校验三个分区组件的 props 结构完全一致。 */
  it('⚠ 三个分区的 prop 完全一致——详情页只喂一个 `:instance`，多一个就是 undefined', () => {
    const shapes = SECTIONS.map(([, component]) => propNames(component))
    expect(new Set(shapes.map((names) => names.join(',')))).toHaveProperty(
      'size',
      1,
    )
  })
})

/** 校验详情页分区路由注册、权限继承与默认跳转契约。 */
describe('分区确实挂在路由上', () => {
  const BASE = '/tools/opcua-servers/:instanceId'
  const records = router.getRoutes()

  /** 校验各分区均具备独立的路由路径。 */
  it.each(['nodes', 'sessions', 'security'])(
    '%s 有自己的地址，可收藏、可后退、刷新还停在这一页',
    (section) => {
      expect(records.map((route) => route.path)).toContain(`${BASE}/${section}`)
    },
  )

  /** 校验各分区子路由均继承父级权限要求。 */
  it('⚠ 子路由继承父级的权限码——子树不重写一份，两处各写必然漂', () => {
    for (const section of ['nodes', 'sessions', 'security']) {
      const resolved = router.resolve(`/tools/opcua-servers/i1/${section}`)
      expect(resolved.meta.permissions, section).toContain('opcua:view')
    }
  })

  /** 校验进入详情基础路径时存在默认重定向。 */
  it('进详情默认落到地址空间，而不是停在一个空壳上', () => {
    const index = records.find((route) => route.path === BASE)
    expect(index?.redirect).toBeDefined()
  })
})

/** 校验 AppTabNav 组件的对外属性契约。 */
describe('AppTabNav 的对外面', () => {
  /** 校验标签导航组件仅声明 items 与 label 属性。 */
  it('收 items 与 label 两个 prop', () => {
    expect(propNames(AppTabNav).sort()).toEqual(['items', 'label'])
  })

  /** 校验标签导航组件不暴露易混淆的 ariaLabel 属性。 */
  it('⚠ 不叫 ariaLabel——与 DOM 的 aria-label 同名会让模板里那一行含糊不清', () => {
    expect(propNames(AppTabNav)).not.toContain('ariaLabel')
  })
})

/** 校验地址空间树与节点详情栏的对外属性和事件契约。 */
describe('树与详情栏的对外面', () => {
  /** 校验树组件仅接收 rows 与 selectedId 属性。 */
  it('树收 rows 与 selectedId', () => {
    expect(propNames(NodeTree).sort()).toEqual(['rows', 'selectedId'])
  })

  /** 校验树组件向外声明预期的交互事件。 */
  it('树只向上报事件，自己不改选中——选中态归页面持有', () => {
    expect(emitNames(NodeTree).sort()).toEqual([
      'collapse',
      'expand',
      'select',
      'toggle',
    ])
  })

  /** 校验详情栏接收节点、实例状态及配置操作状态属性。 */
  it('详情栏接收节点、实例状态与配置操作状态', () => {
    expect(propNames(NodeDetailPanel).sort()).toEqual([
      'configBusy',
      'hasPendingRestart',
      'instanceId',
      'isRunning',
      'node',
      'parentName',
    ])
  })

  /** 校验详情栏向外声明编辑与删除事件。 */
  it('详情栏把编辑与删除交由地址空间处理', () => {
    expect(emitNames(NodeDetailPanel).sort()).toEqual(['edit', 'remove'])
  })
})
