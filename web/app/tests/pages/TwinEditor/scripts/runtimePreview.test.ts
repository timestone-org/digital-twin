/** @fileoverview 验证运行态预览输入将草稿配置注入模块声明的配置键并保留其余节点配置。 */
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { describe, expect, it } from 'vitest'

import { twinRuntimePreviewOf } from '@/pages/TwinEditor/scripts/runtimePreview'

const DRAFT = normalizeTwinConfig({ model: { asset: 'asset:new' } }) // 测试草稿配置

/**
 * 构造测试用的大屏节点载荷。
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
 * 构造测试用的模块清单。
 * @param subEditorKey 子编辑器对应的配置键，传入 null 表示无子编辑器
 */
function manifest(subEditorKey: string | null): ModuleManifest {
  const base = {
    type: 'twin-view',
    displayName: '数字孪生',
    category: '孪生',
    defaultSize: { width: 1280, height: 720 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
  }
  return subEditorKey === null
    ? base
    : {
        ...base,
        subEditor: {
          configKey: subEditorKey,
          routeName: 'twin-editor',
          label: '打开孪生编辑器',
        },
      }
}

/**
 * 创建返回指定子编辑器配置键清单的查找函数。
 * @param key 子编辑器配置键，传入 null 表示无子编辑器
 */
const lookup = (key: string | null) => () => manifest(key)

/** 验证运行态预览输入生成器的配置注入与边界返回行为。 */
describe('twinRuntimePreviewOf', () => {
  /** 验证草稿被注入到清单声明的配置键并保留其余配置。 */
  it('草稿注回清单声明的那个键，其余配置原样带上', () => {
    const input = twinRuntimePreviewOf(node(), DRAFT, lookup('twin'))

    expect(input).toEqual({
      nodeId: 'n1',
      moduleType: 'twin-view',
      config: { title: '一号厂区', twin: DRAFT },
    })
  })

  /** 验证注入结果为当前草稿引用而非节点原有配置。 */
  it('注回的是草稿，不是节点上存量的那一段', () => {
    const input = twinRuntimePreviewOf(node(), DRAFT, lookup('twin'))

    expect(input?.config.twin).toBe(DRAFT)
  })

  /** 验证清单未声明子编辑器时返回 null。 */
  it('清单没声明子编辑器就预览不了', () => {
    expect(twinRuntimePreviewOf(node(), DRAFT, lookup(null))).toBeNull()
  })

  /** 验证模块未注册时返回 null。 */
  it('模块没注册就预览不了', () => {
    expect(twinRuntimePreviewOf(node(), DRAFT, () => undefined)).toBeNull()
  })

  /** 验证节点或草稿缺失时返回 null。 */
  it.each([
    ['节点还没读出来', null, DRAFT],
    ['配置还没读出来', node(), null],
  ])('%s 时给 null', (_name, target, draft) => {
    expect(twinRuntimePreviewOf(target, draft, lookup('twin'))).toBeNull()
  })
})
