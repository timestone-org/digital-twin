/** @fileoverview 验证配置预览运行态视图按大屏尺寸等比缩放渲染草稿并处理缺失条件。 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import TwinRuntimePreview from '@/pages/TwinEditor/components/TwinRuntimePreview.vue'

const seam = vi.hoisted(() => ({ manifest: null as ModuleManifest | null }))

vi.mock('@dt/modules', () => ({ getModule: () => seam.manifest ?? undefined }))

const DRAFT = normalizeTwinConfig({ model: { asset: 'asset:new' } }) // 测试草稿配置

// 孪生视图模块测试清单
const MANIFEST: ModuleManifest = {
  type: 'twin-view',
  displayName: '数字孪生',
  category: '孪生',
  defaultSize: { width: 1280, height: 720 },
  configSchema: [],
  bindings: [],
  subEditor: {
    configKey: 'twin',
    routeName: 'twin-editor',
    label: '打开孪生编辑器',
  },
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用大屏节点载荷。
 * @param overrides 需要覆盖的节点字段
 */
function node(
  overrides: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'twin-view',
    x: 0,
    y: 0,
    w: 1280,
    h: 720,
    zIndex: 1,
    isVisible: true,
    configJson: { title: '一号厂区', twin: { model: { asset: 'asset:old' } } },
    bindings: [],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

/**
 * 挂载运行态预览组件。
 * @param props 需要覆盖的组件属性
 */
function mountPreview(props: Record<string, unknown> = {}) {
  return mount(TwinRuntimePreview, {
    props: {
      node: node(),
      config: DRAFT,
      bindings: [],
      readBinding: () => () => ({ state: 'error', message: '没装取数' }),
      ...props,
    },
    global: { stubs: { ModuleRenderer: true } },
  })
}

beforeEach(() => {
  seam.manifest = MANIFEST
})

/** 验证运行态预览初始挂载渲染及尺寸标注。 */
describe('挂载', () => {
  /** 验证挂载后渲染预览框并展示节点设计尺寸。 */
  it('挂上即画运行态渲染，并写明大屏上占多大', () => {
    const wrapper = mountPreview()

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('1280 × 720')
    wrapper.unmount()
  })
})

/** 验证预览框与内部舞台按大屏节点比例缩放。 */
describe('比例', () => {
  /** 验证横向节点预览框保持节点自身宽高比。 */
  it('框按大屏格子的宽高比缩，不是按一个固定比例', () => {
    const wrapper = mountPreview()

    const style = wrapper.get('[data-test="preview-box"]').attributes('style')
    expect(style).toContain('width: 320px')
    expect(style).toContain('height: 180px')
  })

  /** 验证竖长节点预览框按自身比例缩放并受高度上限约束。 */
  it('竖长的格子照样按它自己的比例，高度到上限为止', () => {
    const wrapper = mountPreview({ node: node({ w: 400, h: 800 }) })

    const style = wrapper.get('[data-test="preview-box"]').attributes('style')
    expect(style).toContain('width: 260px')
    expect(style).toContain('height: 520px')
  })

  /** 验证内部舞台按设计像素尺寸渲染并整体等比缩放。 */
  it('里层按设计像素铺开，再整体缩到框那么大', () => {
    const wrapper = mountPreview()

    const style = wrapper.get('.twin-preview__stage').attributes('style')
    expect(style).toContain('width: 1280px')
    expect(style).toContain('height: 720px')
    expect(style).toContain('scale(0.25)')
  })

  /** 验证预览区域展示大屏节点设计像素尺寸。 */
  it('尺寸上写着大屏上占多大', () => {
    const wrapper = mountPreview()

    expect(wrapper.text()).toContain('1280 × 720')
  })
})

/** 验证传递给底层渲染器的主题、卡片外观与草稿配置。 */
describe('喂给模块的东西', () => {
  /** 验证预览宿主继承大屏主题并将默认卡片样式传入渲染器。 */
  it('预览宿主使用所在大屏的主题并把整屏卡片缺省交给运行渲染器', () => {
    const card = { borderStyle: 'glass', radius: 16 }
    const wrapper = mountPreview({
      dashboard: {
        themeJson: { __base: 'cockpit-glass' },
        chromeJson: { card },
      },
      node: node({ configJson: { __cardStyle: { radius: 8 } } }),
    })
    const stage = wrapper.get('.twin-preview__stage')
    expect(stage.classes()).toContain('dt-dashboard-stage')
    expect(stage.attributes('style')).toContain('--accent-primary: #22d3ee')
    const renderer = wrapper.getComponent({ name: 'ModuleRenderer' })
    expect(renderer.props('cardChrome')).toEqual(card)
    expect(renderer.props('config')).toMatchObject({
      __cardStyle: { radius: 8 },
    })
    wrapper.unmount()
  })

  /** 验证草稿配置注入节点配置且其余字段保持原样。 */
  it('注回的是内存里的草稿，其余配置原样带上', () => {
    const wrapper = mountPreview()

    const renderer = wrapper.getComponent({ name: 'ModuleRenderer' })
    expect(renderer.props('config')).toEqual({ title: '一号厂区', twin: DRAFT })
    expect(renderer.props('moduleType')).toBe('twin-view')
  })
})

/** 验证模块未注册或尺寸无效时的无法预览提示。 */
describe('无法预览的时候', () => {
  /** 验证模块未注册时展示无法预览提示。 */
  it('模块没注册就直说，不留一块空白', () => {
    seam.manifest = null
    const wrapper = mountPreview()

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('无法预览')
  })

  /** 验证节点尺寸无效时展示无法预览提示。 */
  it('大屏上取不到尺寸时也直说', () => {
    const wrapper = mountPreview({ node: node({ w: 0 }) })

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
    expect(wrapper.text()).toContain('无法预览')
  })
})
