/** @fileoverview 校验采集主从页面、弹窗及子组件的对外属性与事件契约。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import BrowsePanel from '@/pages/Collect/components/BrowsePanel.vue'
import ForceDeleteDialog from '@/pages/Collect/components/ForceDeleteDialog.vue'
import ImportNodesDialog from '@/pages/Collect/components/ImportNodesDialog.vue'
import ImportPointsDialog from '@/pages/Collect/components/ImportPointsDialog.vue'
import HttpPointMappingDialog from '@/pages/Collect/components/HttpPointMappingDialog.vue'
import HttpSourceFields from '@/pages/Collect/components/HttpSourceFields.vue'
import S7DbBatchDialog from '@/pages/Collect/components/S7DbBatchDialog.vue'
import S7SourceFields from '@/pages/Collect/components/S7SourceFields.vue'
import NodeTable from '@/pages/Collect/components/NodeTable.vue'
import PointFormDialog from '@/pages/Collect/components/PointFormDialog.vue'
import PointValueCell from '@/pages/Collect/components/PointValueCell.vue'
import SourceFormDialog from '@/pages/Collect/components/SourceFormDialog.vue'
import SourceListItem from '@/pages/Collect/components/SourceListItem.vue'
import SourceStateTag from '@/pages/Collect/components/SourceStateTag.vue'
import WriteValueDialog from '@/pages/Collect/components/WriteValueDialog.vue'
import { router } from '@/router'

/**
 * 读取组件对外声明的属性或事件名称列表。
 * @param component 目标组件对象
 * @param field 要读取的声明字段名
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
 * 读取组件对外声明的属性名称列表。
 * @param component 目标组件对象
 */
function propNames(component: unknown): string[] {
  return faceNames(component, 'props')
}

/**
 * 读取组件对外声明的事件名称列表。
 * @param component 目标组件对象
 */
function emitNames(component: unknown): string[] {
  return faceNames(component, 'emits')
}

// 待校验共同属性的采集主从分区列表
const PANELS = [
  ['点位', NodeTable],
  ['在线浏览', BrowsePanel],
] as const

/** 校验采集主从页各分区共享统一属性契约。 */
describe('主从页两个分区收同一个 prop', () => {
  /** 验证分区组件仅接收数据源属性。 */
  it.each(PANELS)('%s 收 source', (_label, component) => {
    expect(propNames(component)).toEqual(['source'])
  })
})

/** 校验采集主从页面的路由注册契约。 */
describe('主从单页挂在路由上', () => {
  /** 验证采集主从页面为单页路由且无详情子路由。 */
  it('/collect/opcua 是一整页，不再有 :sourceId 详情子路由', () => {
    const paths = router.getRoutes().map((route) => route.path)
    expect(paths).toContain('/collect/opcua')
    expect(paths.some((path) => path.startsWith('/collect/opcua/:'))).toBe(
      false,
    )
  })
})

/** 校验采集相关弹窗与配置面板的对外属性和事件。 */
describe('弹窗的对外面', () => {
  /** 验证 HTTP 样例映射弹窗的对外属性与事件。 */
  it('HTTP 样例映射只收来源身份，创建后通知通用点位表刷新', () => {
    expect(propNames(HttpPointMappingDialog).sort()).toEqual([
      'modelValue',
      'sourceId',
    ])
    expect(emitNames(HttpPointMappingDialog).sort()).toEqual([
      'imported',
      'update:modelValue',
    ])
  })

  /** 验证西门子 S7 DB 块批量建点弹窗的对外属性与事件。 */
  it('西门子 S7 DB 块批量建点只收来源身份，创建后通知点位表刷新', () => {
    expect(propNames(S7DbBatchDialog).sort()).toEqual([
      'modelValue',
      'sourceId',
    ])
    expect(emitNames(S7DbBatchDialog).sort()).toEqual([
      'imported',
      'update:modelValue',
    ])
  })

  /** 验证西门子 S7 连接参数面板不接收凭据且仅同步配置。 */
  it('西门子 S7 连接参数面板只经 modelValue 同步 options_json，不收凭据', () => {
    expect(propNames(S7SourceFields)).toContain('modelValue')
    expect(propNames(S7SourceFields)).not.toContain('credential')
    expect(emitNames(S7SourceFields)).toEqual(['update:modelValue'])
  })

  /** 验证 HTTP 认证配置面板的对外属性与事件。 */
  it('HTTP 认证秘密使用独立字段；清凭据走「无认证」，不另设开关', () => {
    expect(propNames(HttpSourceFields)).toEqual(
      expect.arrayContaining([
        'modelValue',
        'username',
        'credential',
        'hasCredential',
        'isEdit',
      ]),
    )
    expect(propNames(HttpSourceFields)).not.toContain('isCleared')
    expect(emitNames(HttpSourceFields).sort()).toEqual([
      'update:credential',
      'update:modelValue',
      'update:username',
    ])
  })
  /** 验证数据源表单弹窗的对外属性与事件。 */
  it('数据源表单收 source（编辑态）与在途 loading，抛建与改两种意图', () => {
    expect(propNames(SourceFormDialog).sort()).toEqual([
      'fixedProtocol',
      'loading',
      'modelValue',
      'source',
    ])
    expect(emitNames(SourceFormDialog).sort()).toEqual([
      'create',
      'update',
      'update:modelValue',
    ])
  })

  /** 验证省略加载状态时数据源表单按钮默认可用且可取消。 */
  it('旧调用方省略 loading 时默认空闲，创建与取消仍可操作', async () => {
    const wrapper = mount(SourceFormDialog, {
      props: { modelValue: true, source: null, fixedProtocol: 'opcua' },
      global: { stubs: { Teleport: true } },
    })
    try {
      expect(wrapper.props('loading')).toBe(false)
      const buttons = wrapper.findAll('button')
      const create = buttons.find((button) => button.text() === '创建')
      const cancel = buttons.find((button) => button.text() === '取消')
      expect(create?.attributes('disabled')).toBeUndefined()
      expect(cancel?.attributes('disabled')).toBeUndefined()
      expect(create).toBeDefined()
      expect(cancel).toBeDefined()
      await cancel?.trigger('click')
      expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证点位表单弹窗的对外属性与事件。 */
  it('点位表单收 point 与在途标记，抛建与改两种意图', () => {
    expect(propNames(PointFormDialog).sort()).toEqual([
      'busy',
      'modelValue',
      'point',
      'protocol',
    ])
    expect(emitNames(PointFormDialog).sort()).toEqual([
      'create',
      'update',
      'update:modelValue',
    ])
  })

  /** 验证写值弹窗接收当前读数并声明写值事件。 */
  it('写值弹窗收当前读数——核对现值是下发前唯一的一道人工防线', () => {
    expect(propNames(WriteValueDialog).sort()).toEqual([
      'busy',
      'modelValue',
      'point',
      'sample',
    ])
    expect(emitNames(WriteValueDialog).sort()).toEqual([
      'update:modelValue',
      'write',
    ])
  })

  /** 验证 CSV 导入弹窗的对外属性。 */
  it('CSV 导入弹窗接收数据源身份和协议，已有编码由它自己全量扫', () => {
    expect(propNames(ImportPointsDialog).sort()).toEqual([
      'modelValue',
      'source',
    ])
  })

  /** 验证浏览导入弹窗的对外属性与事件。 */
  it('浏览导入弹窗收草稿与已用编码——判重要同时看本批与库里', () => {
    expect(propNames(ImportNodesDialog).sort()).toEqual([
      'drafts',
      'loading',
      'modelValue',
      'takenCodes',
    ])
    expect(emitNames(ImportNodesDialog).sort()).toEqual([
      'confirm',
      'update:modelValue',
    ])
  })

  /** 验证强制删除确认弹窗的对外属性与事件。 */
  it('强删弹窗以 conflict 非空进入二级确认，confirm 带 force 布尔', () => {
    expect(propNames(ForceDeleteDialog).sort()).toEqual([
      'conflict',
      'details',
      'loading',
      'message',
      'modelValue',
      'name',
      'title',
    ])
    expect(emitNames(ForceDeleteDialog).sort()).toEqual([
      'confirm',
      'update:modelValue',
    ])
  })
})

/** 校验采集展示小组件的对外属性与事件。 */
describe('小件的对外面', () => {
  /** 验证状态徽标同时接收运行态与启用态属性。 */
  it('状态徽标同时收运行态与启用态——两件事不许合成一个灯', () => {
    expect(propNames(SourceStateTag).sort()).toEqual(['isEnabled', 'runtime'])
  })

  /** 验证当前值单元格接收读数、陈旧标记与单位属性。 */
  it('当前值格收读数与单位', () => {
    expect(propNames(PointValueCell).sort()).toEqual([
      'sample',
      'stale',
      'unit',
    ])
  })

  /** 验证数据源列表项的对外属性与选择事件。 */
  it('源条目收 source 与选中态，点击抛 select', () => {
    expect(propNames(SourceListItem).sort()).toEqual(['active', 'source'])
    expect(emitNames(SourceListItem)).toEqual(['select'])
  })
})
