/** @fileoverview 孪生编辑器绑定操作与挑点弹窗联动行为的测试。 */
import type { CollectPoint } from '@dt/contracts'
import { __resetProviders } from '@dt/datasources'
import { normalizeTwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { defineComponent, h, shallowRef } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { createTwinDoc, type TwinDoc } from '@/pages/TwinEditor/scripts/twinDoc'
import {
  useTwinBindings,
  type TwinBindings,
} from '@/pages/TwinEditor/scripts/useTwinBindings'

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({ subscribe: () => () => undefined }),
}))

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({ anchors: [{ id: 'a1' }] })

// 测试用采集点位样本
const POINT: CollectPoint = {
  id: 'pt-1',
  source_id: 'src-1',
  node_key: 'ns=2;s=T1',
  code: 'T1',
  name: '1 号温度',
  address: 'ns=2;s=T1',
  data_type: 'float',
  unit: '℃',
  sampling_interval_ms: 1000,
  deadband: 0,
  archive_enabled: true,
  archive_max_interval_ms: 60_000,
  archive_retention_days: null,
  created_at: '',
  updated_at: '',
}

/**
 * 挂载使用绑定组合式函数的测试组件。
 * @param doc 测试用文档态实例
 */
function mountBindings(doc: TwinDoc | null) {
  const held = shallowRef(doc)
  const holder: { api: TwinBindings | null } = { api: null }
  const host = defineComponent({
    /** 初始化测试宿主组件。 */
    setup() {
      holder.api = useTwinBindings(
        () => held.value,
        () => 'd1',
        () => 'n1',
        () => CONFIG,
      )
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  const api = holder.api
  if (api === null) throw new Error('composable 没装上')
  return { wrapper, api }
}

beforeEach(() => {
  __resetProviders()
})

/** 测试绑定操作对文档态的更新。 */
describe('接到文档态上', () => {
  /** 验证绑定字段后会出现在绑定列表中。 */
  it('绑一个槽之后绑定表里就有它', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)

    api.bind('anchorValues[0].value')

    expect(api.bindings.value.map((item) => item.fieldKey)).toEqual([
      'anchorValues[0].value',
    ])
  })

  /** 验证解绑后会从绑定列表中移除。 */
  it('解绑之后就没了', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)
    api.bind('anchorValues[0].value')

    api.drop('anchorValues[0].value')

    expect(api.bindings.value).toEqual([])
  })
})

/** 测试挑点弹窗与绑定更新的联动行为。 */
describe('挑点弹窗', () => {
  /** 验证挑点后写入点位键并关闭弹窗。 */
  it('挑完把点位身份写进那一条绑定，并把弹窗关上', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)
    api.bind('anchorValues[0].value')
    api.pickingFieldKey.value = 'anchorValues[0].value'

    api.pickPoint(POINT)

    expect(api.bindings.value[0]?.nodeKey).toBe('ns=2;s=T1')
    expect(api.pickingFieldKey.value).toBeNull()
  })

  /** 验证挑点弹窗副标题展示可读字段名而非内部键。 */
  it('弹窗副标题是给人看的那一行名字，不是内部键', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)

    expect(api.pickingLabel.value).toBeNull()
    api.pickingFieldKey.value = 'anchorValues[0].value'

    expect(api.pickingLabel.value).toContain('锚点读数')
    expect(api.pickingLabel.value).not.toContain('anchorValues')
  })

  /** 验证弹窗未开启时挑点不写入任何绑定。 */
  it('弹窗没开时挑到的点位不写给任何人', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)
    api.bind('anchorValues[0].value')

    api.pickPoint(POINT)

    expect(api.bindings.value[0]?.nodeKey).toBeNull()
  })

  /** 验证关闭弹窗仅清除挑点状态而不移除绑定。 */
  it('关掉弹窗只清开关，不动绑定', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)
    api.bind('anchorValues[0].value')
    api.pickingFieldKey.value = 'anchorValues[0].value'

    api.closePicker(false)

    expect(api.pickingFieldKey.value).toBeNull()
    expect(api.bindings.value).toHaveLength(1)
  })

  /** 验证弹窗保持打开时不会清除当前挑点字段。 */
  it('弹窗回报开着时不动挑点状态', () => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { api } = mountBindings(doc)
    api.pickingFieldKey.value = 'anchorValues[0].value'

    api.closePicker(true)

    expect(api.pickingFieldKey.value).toBe('anchorValues[0].value')
  })
})

/** 测试文档未加载时的空操作兜底行为。 */
describe('文档还没读出来', () => {
  /** 验证文档为空时绑定列表为空且操作不抛错。 */
  it('绑定表是空的，动作全是空操作而不是抛异常', () => {
    const { api } = mountBindings(null)

    api.bind('anchorValues[0].value')
    api.drop('anchorValues[0].value')
    api.removeRow('anchorValues', 0)

    expect(api.bindings.value).toEqual([])
  })
})

/** 验证动画字段首次挑点直接创建完整绑定并支持取消与撤销。 */
it('动画首次挑点直接创建完整绑定，取消不创建，撤销一次移除', () => {
  const config = normalizeTwinConfig({
    model: { animations: { controls: [{ clip: 'spin', mode: 'point' }] } },
  })
  const doc = createTwinDoc({ config, bindings: [] })
  const { api, wrapper } = mountBindings(doc)
  api.pickingFieldKey.value = 'animationValues[0].value'
  api.closePicker(false)
  expect(doc.bindings.value).toEqual([])
  api.pickingFieldKey.value = 'animationValues[0].value'
  api.pickPoint(POINT)
  expect(doc.bindings.value[0]).toMatchObject({
    fieldKey: 'animationValues[0].value',
    nodeKey: 'ns=2;s=T1',
    sourceKind: 'opcua',
  })
  doc.undo()
  expect(doc.bindings.value).toEqual([])
  wrapper.unmount()
})

/** 验证能量流子字段首次挑点可直接创建完整绑定。 */
it('能量流非首子槽首次挑点直接创建完整绑定', () => {
  const flowConfig = normalizeTwinConfig({
    flows: [{ id: 'f1', name: '冷媒主路' }],
  })
  const doc = createTwinDoc({ config: flowConfig, bindings: [] })
  const { api, wrapper } = mountBindings(doc)
  api.pickingFieldKey.value = 'flowValues[0].active'
  api.pickPoint(POINT)
  expect(doc.bindings.value[0]).toMatchObject({
    fieldKey: 'flowValues[0].active',
    nodeKey: 'ns=2;s=T1',
    sourceKind: 'opcua',
  })
  wrapper.unmount()
})
