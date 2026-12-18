/**
 * @fileoverview 采集主从单页对外面的契约。
 *
 * ⚠ 存在的理由只有一条：**模板里的 prop 名、插槽名、组件注册名写错时，
 * typecheck 与 lint 双双放行**。主从页往两个分区里喂 `source`，把某个分区的
 * prop 改名成别的，编译一路绿，运行时那个分区收到 undefined，页面白掉——
 * 没有任何一道现成的闸门会响。
 */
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
 * 读组件对外面上的某个名字表。`<script setup>` 编译出来的 props / emits
 * 可能是数组也可能是对象，统一成名字数组。
 * @param component 组件本身
 * @param field 'props' 或 'emits'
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

function propNames(component: unknown): string[] {
  return faceNames(component, 'props')
}

function emitNames(component: unknown): string[] {
  return faceNames(component, 'emits')
}

const PANELS = [
  ['点位', NodeTable],
  ['在线浏览', BrowsePanel],
] as const

describe('主从页两个分区收同一个 prop', () => {
  it.each(PANELS)('%s 收 source', (_label, component) => {
    expect(propNames(component)).toEqual(['source'])
  })
})

describe('主从单页挂在路由上', () => {
  it('/collect/opcua 是一整页，不再有 :sourceId 详情子路由', () => {
    const paths = router.getRoutes().map((route) => route.path)
    expect(paths).toContain('/collect/opcua')
    expect(paths.some((path) => path.startsWith('/collect/opcua/:'))).toBe(
      false,
    )
  })
})

describe('弹窗的对外面', () => {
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

  it('西门子 S7 连接参数面板只经 modelValue 同步 options_json，不收凭据', () => {
    expect(propNames(S7SourceFields)).toContain('modelValue')
    expect(propNames(S7SourceFields)).not.toContain('credential')
    expect(emitNames(S7SourceFields)).toEqual(['update:modelValue'])
  })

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

  it('CSV 导入弹窗接收数据源身份和协议，已有编码由它自己全量扫', () => {
    expect(propNames(ImportPointsDialog).sort()).toEqual([
      'modelValue',
      'source',
    ])
  })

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

describe('小件的对外面', () => {
  it('状态徽标同时收运行态与启用态——两件事不许合成一个灯', () => {
    expect(propNames(SourceStateTag).sort()).toEqual(['isEnabled', 'runtime'])
  })

  it('当前值格收读数与单位', () => {
    expect(propNames(PointValueCell).sort()).toEqual([
      'sample',
      'stale',
      'unit',
    ])
  })

  it('源条目收 source 与选中态，点击抛 select', () => {
    expect(propNames(SourceListItem).sort()).toEqual(['active', 'source'])
    expect(emitNames(SourceListItem)).toEqual(['select'])
  })
})
