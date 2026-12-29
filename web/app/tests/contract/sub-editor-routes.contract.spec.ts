/**
 * @fileoverview 校验模块清单声明的子编辑器路由、参数、配置键、访问权限及入口跳转契约。
 */
import { PERMISSION_CODES } from '@dt/contracts'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import {
  __resetConfigControls,
  listModules,
  registerBuiltinModules,
} from '@dt/modules'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it } from 'vitest'
import { computed, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import type { RouteRecordRaw, Router } from 'vue-router'

import { isAllowed } from '@/features/auth/permissions'
import { installConfigControls } from '@/features/dashboard/configControls'
import PropertyPanel from '@/pages/DashboardEditor/components/PropertyPanel.vue'
import { useSubEditorEntry } from '@/pages/DashboardEditor/scripts/useSubEditorEntry'
import { routes } from '@/router/index'

registerBuiltinModules()

const declared = listModules().flatMap((manifest) =>
  manifest.subEditor === undefined
    ? []
    : [{ type: manifest.type, manifest, subEditor: manifest.subEditor }],
)

// 示例大屏节点
const NODE: DashboardNodePayload = {
  id: 'node-1',
  dashboardId: 'dash-1',
  parentId: null,
  clientKey: null,
  moduleType: 'demo',
  x: 0,
  y: 0,
  w: 100,
  h: 100,
  zIndex: 0,
  isVisible: true,
  configJson: {},
  createdAt: '',
  updatedAt: '',
  bindings: [],
}

const Blank = defineComponent({ name: 'BlankPage', render: () => null })

/** 创建仅保留路由名称与路径的测试路由实例。 */
function stubRouter(): Router {
  const records: RouteRecordRaw[] = routes.flatMap((route) =>
    route.name === undefined
      ? []
      : [{ path: route.path, name: route.name, component: Blank }],
  )
  return createRouter({ history: createMemoryHistory(), routes: records })
}

/**
 * 挂载属性面板并点击子编辑器入口按钮，返回跳转后的路由实例。
 * @param manifest 待测试的模块清单
 */
async function clickEntry(manifest: ModuleManifest): Promise<Router> {
  const router = stubRouter()
  const Host = defineComponent({
    name: 'EntryHost',
    /** 注入子编辑器入口并返回属性面板渲染函数。 */
    setup() {
      useSubEditorEntry({
        dashboardId: () => NODE.dashboardId,
        selectedId: computed(() => NODE.id),
        isDirty: () => false,
        save: () => Promise.resolve(),
        confirm: { ask: () => Promise.resolve(true) },
        toast: { error: () => undefined },
      })
      return () => h(PropertyPanel, { node: NODE, manifest })
    },
  })

  const wrapper = mount(Host, { global: { plugins: [router] } })
  const button = wrapper
    .findAll('button')
    .find((item) => item.text() === manifest.subEditor?.label)
  expect(button).toBeDefined()
  await button?.trigger('click')
  await flushPromises()
  return router
}

beforeEach(() => {
  __resetConfigControls()
  installConfigControls()
})

/** 校验子编辑器清单声明的完整性。 */
describe('子编辑器的声明', () => {
  /** 确认至少存在一个声明了子编辑器的模块。 */
  it('至少有一个模块声明了子编辑器，否则这条契约在空跑', () => {
    expect(declared.length).toBeGreaterThan(0)
  })

  /** 校验子编辑器声明的路由名已注册。 */
  it.each(declared)('$type 的路由名在路由表里存在', ({ subEditor }) => {
    const names = routes.map((route) => route.name)
    expect(names).toContain(subEditor.routeName)
  })

  /** 校验子编辑器路由包含大屏与节点路径参数。 */
  it.each(declared)('$type 的路由接 dashboardId 与 nodeId', ({ subEditor }) => {
    const route = routes.find((item) => item.name === subEditor.routeName)
    expect(route?.path).toContain(':dashboardId')
    expect(route?.path).toContain(':nodeId')
  })

  /** 校验子编辑器声明的配置键存在于模块配置模式中。 */
  it.each(declared)(
    '$type 声明的 configKey 在它自己的 schema 里',
    ({ manifest, subEditor }) => {
      const keys = manifest.configSchema.map((field) => field.key)
      expect(keys).toContain(subEditor.configKey)
    },
  )
})

/** 校验编辑器及子编辑器路由同时要求大屏查看与编辑权限。 */
it.each([
  'dashboard-editor',
  ...declared.map(({ subEditor }) => subEditor.routeName),
])('%s 同时要求读取与编辑大屏权限', (name) => {
  const route = routes.find((item) => item.name === name)
  const required = route?.meta?.permissions ?? []
  const mode = route?.meta?.permissionMode
  const { dashboardView, dashboardEdit } = PERMISSION_CODES

  expect(isAllowed(new Set([dashboardView]), required, mode)).toBe(false)
  expect(isAllowed(new Set([dashboardEdit]), required, mode)).toBe(false)
  expect(
    isAllowed(new Set([dashboardView, dashboardEdit]), required, mode),
  ).toBe(true)
})

/** 校验点击入口按钮后的实际路由跳转行为。 */
describe('入口真的跳得过去', () => {
  /** 校验点击入口后跳转到声明的路由名称。 */
  it.each(declared)(
    '$type 的入口按钮点下去落在它声明的那一页',
    async ({ manifest, subEditor }) => {
      const router = await clickEntry(manifest)

      expect(router.currentRoute.value.name).toBe(subEditor.routeName)
    },
  )

  /** 校验点击入口跳转时携带大屏与节点标识参数。 */
  it.each(declared)(
    '$type 跳过去时带上大屏与节点两个参数',
    async ({ manifest }) => {
      const router = await clickEntry(manifest)

      expect(router.currentRoute.value.params).toEqual({
        dashboardId: NODE.dashboardId,
        nodeId: NODE.id,
      })
    },
  )
})
