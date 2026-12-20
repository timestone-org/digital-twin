/**
 * @fileoverview 验证画布节点在设计态下合并演示配置时仅补充内容键并保持位置更新时的配置引用稳定。
 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { ModuleRenderer } from '@dt/runtime'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import CanvasNode from '@/pages/DashboardEditor/components/CanvasNode.vue'

enableAutoUnmount(afterEach)

// 声明内容键的图片演示模块清单
const IMAGE: ModuleManifest = {
  type: 'demo-image',
  displayName: '演示图片',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  contentKeys: ['src'],
  bindings: [],
  preview: { config: { src: 'linear-gradient(red, blue)', fit: 'cover' } },
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

// 未声明内容键的通用演示模块清单
const BARE: ModuleManifest = {
  type: 'demo-bare',
  displayName: '演示',
  category: '演示',
  chrome: 'bare',
  defaultSize: { width: 100, height: 100 },
  configSchema: [],
  bindings: [],
  preview: { config: { title: '演示标题' } },
  component: () => Promise.resolve({ default: { template: '<i />' } }),
}

/**
 * 构造测试用画布节点数据。
 * @param moduleType 模块类型标识
 * @param configJson 节点配置对象
 */
function node(
  moduleType: string,
  configJson: Record<string, unknown>,
): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType,
    x: 0,
    y: 0,
    w: 100,
    h: 100,
    zIndex: 0,
    isVisible: true,
    configJson,
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 挂载画布节点组件测试实例。
 * @param target 目标画布节点数据
 */
function mountNode(target: DashboardNodePayload) {
  return mount(CanvasNode, {
    props: {
      frame: {
        id: 'n1',
        left: 0,
        top: 0,
        width: 100,
        height: 100,
        depth: 0,
        isVisible: true,
        zIndex: 0,
      },
      node: target,
      getManifest: (type: string) => (type === IMAGE.type ? IMAGE : BARE),
      cardChrome: {},
      isSelected: false,
      pinnedEdge: null,
      zIndex: 0,
    },
    global: { stubs: { ModuleRenderer: true } },
  })
}

/**
 * 提取画布节点传递给渲染器的配置属性。
 * @param target 目标画布节点数据
 */
function configOf(target: DashboardNodePayload): unknown {
  return mountNode(target).getComponent(ModuleRenderer).props('config')
}

/** 验证设计态下演示配置的合并规则。 */
describe('设计态演示配置', () => {
  /** 验证演示配置不覆盖声明了内容键节点的观感键。 */
  it('⚠ 演示值不盖观感键：选了图的节点按自己的填充方式画', () => {
    expect(configOf(node(IMAGE.type, { src: 'asset:a1' }))).toEqual({
      src: 'asset:a1',
    })
  })

  /** 验证空配置节点会填充演示内容键默认值。 */
  it('空节点照样补上演示内容', () => {
    expect(configOf(node(IMAGE.type, {}))).toEqual({
      src: 'linear-gradient(red, blue)',
    })
  })

  /** 验证未声明内容键的模块完整补全演示配置。 */
  it('没声明内容键的模块，演示配置照旧整份补', () => {
    expect(configOf(node(BARE.type, {}))).toEqual({ title: '演示标题' })
  })

  /** 验证节点平移时保持配置引用不变且内容修改正常更新。 */
  it('平移保持模块配置，内容编辑仍更新模块', async () => {
    const previous = node(BARE.type, { title: '原有标题' })
    const wrapper = mountNode(previous)
    const renderer = wrapper.getComponent(ModuleRenderer)
    const config = renderer.props('config')
    const moved = { ...previous, x: 40, y: 20 }

    await wrapper.setProps({ node: moved })
    expect(renderer.props('config')).toBe(config)

    await wrapper.setProps({
      node: { ...moved, configJson: { title: '新标题' } },
    })
    expect(renderer.props('config')).toEqual({ title: '新标题' })
  })
})
