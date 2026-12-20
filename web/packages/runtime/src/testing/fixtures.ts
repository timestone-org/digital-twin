/** @fileoverview 运行时测试用夹具，提供模块清单、画布节点、绑定与假模块组件的构造方法。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  ModuleManifest,
  ModuleMeta,
} from '@dt/contracts'
import { defineComponent, h, type Component, type PropType } from 'vue'

import type { GetModuleManifest } from '../nodeTree'

const STAMP = '2026-08-14T00:00:00Z' // 固定测试时间戳

/** 假模块组件配置选项。 */
export interface FakeModuleOptions {
  /** 渲染根节点的类名标记。 */
  mark: string
  /** 是否渲染默认插槽。 */
  hasSlot?: boolean
  /** 渲染时抛出的异常消息；传空串仍会抛出异常。 */
  throws?: string
}

/**
 * 构造将配置、值与元信息输出到数据属性的假模块组件。
 * @param options 假模块配置选项
 */
export function fakeModuleComponent(options: FakeModuleOptions): Component {
  return defineComponent({
    name: 'FakeModule',
    props: {
      config: {
        type: Object as PropType<Record<string, unknown>>,
        required: true,
      },
      values: {
        type: Object as PropType<Record<string, unknown>>,
        required: true,
      },
      meta: { type: Object as PropType<ModuleMeta>, required: false },
    },
    /**
     * 初始化假模块渲染函数。
     * @param props 组件属性
     */
    setup(props, { slots }) {
      return () => {
        if (options.throws !== undefined) throw new Error(options.throws)
        return h(
          'div',
          {
            class: options.mark,
            'data-config': JSON.stringify(props.config),
            'data-values': JSON.stringify(props.values),
            'data-meta': JSON.stringify(props.meta ?? null),
          },
          options.hasSlot === true ? slots.default?.() : undefined,
        )
      }
    },
  })
}

/**
 * 将组件包装为异步模块默认导出对象。
 * @param component 待包装组件
 */
export function asAsyncModule(
  component: Component,
): Promise<{ default: Component }> {
  return Promise.resolve({ default: component })
}

/**
 * 构造最小可用的模块清单。
 * @param overrides 清单覆盖项
 */
export function fakeManifest(
  overrides: Partial<ModuleManifest> & Pick<ModuleManifest, 'type'>,
): ModuleManifest {
  return {
    displayName: overrides.type,
    category: '测试',
    defaultSize: { width: 200, height: 100 },
    configSchema: [],
    bindings: [],
    component: () =>
      asAsyncModule(fakeModuleComponent({ mark: 'fake-module' })),
    ...overrides,
  }
}

/**
 * 根据模块清单列表构造按类型查找的解析函数。
 * @param manifests 模块清单列表
 */
export function fakeCatalog(
  manifests: readonly ModuleManifest[],
): GetModuleManifest {
  const byType = new Map(manifests.map((manifest) => [manifest.type, manifest]))
  return (moduleType) => byType.get(moduleType)
}

/**
 * 构造测试用画布节点数据。
 * @param overrides 节点覆盖项
 */
export function fakeNode(
  overrides: Partial<DashboardNodePayload> &
    Pick<DashboardNodePayload, 'id' | 'moduleType'>,
): DashboardNodePayload {
  return {
    dashboardId: 'dashboard-1',
    parentId: null,
    clientKey: null,
    x: 0,
    y: 0,
    w: 200,
    h: 100,
    zIndex: 1,
    isVisible: true,
    configJson: {},
    createdAt: STAMP,
    updatedAt: STAMP,
    bindings: [],
    ...overrides,
  }
}

/**
 * 构造测试用绑定载荷数据。
 * @param overrides 绑定覆盖项
 */
export function fakeBinding(
  overrides: Partial<BindingPayload> &
    Pick<BindingPayload, 'id' | 'fieldKey' | 'sourceKind'>,
): BindingPayload {
  return {
    nodeId: 'node-1',
    nodeKey: null,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: STAMP,
    updatedAt: STAMP,
    ...overrides,
  }
}
