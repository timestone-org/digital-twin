/**
 * @fileoverview 节点样式实时更新与内置样式覆盖解析的契约测试。
 */
import { TWIN_2D_BUILTIN_NODE_STYLES, twin2dStyleResolver } from '@dt/twin2d'
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import CanvasNodeLayer from '@/pages/Twin2dEditor/components/CanvasNodeLayer.vue'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'
import {
  twin2dNodeStyleOf,
  updateNodeStyle,
} from '@/pages/Twin2dEditor/scripts/styleOps'

/** 缺失测试夹具样式时抛出错误。 */
function throwMissing(): never {
  throw new Error('夹具没通过归一化')
}

// 默认内置节点样式夹具
const BUILTIN: Twin2dNodeStyle =
  TWIN_2D_BUILTIN_NODE_STYLES[0] ?? throwMissing()

/**
 * 构造仅含单行文字的测试节点样式。
 * @param text 显示文字内容
 */
function styleOf(text: string): Twin2dNodeStyle {
  return (
    normalizeTwin2dConfig({
      styles: [
        {
          id: 'st',
          name: '换热器',
          size: { w: 120, h: 80 },
          prims: [{ id: 't1', kind: 'txt', src: { kind: 'lit', text } }],
        },
      ],
    }).styles[0] ?? throwMissing()
  )
}

// 包含单个样式与节点的测试配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  styles: [styleOf('改之前')],
  nodes: [{ id: 'n1', styleId: 'st', x: 10, y: 10 }],
})

/**
 * 挂载节点图层组件用于样式更新断言。
 * @param nodeStyles 传入的节点样式列表
 */
function mountLayer(nodeStyles: readonly Twin2dNodeStyle[]) {
  return mount(CanvasNodeLayer, {
    props: {
      nodes: CONFIG.nodes,
      nodeStyles,
      selectedIds: ['n1'],
      snap: TWIN_2D_DEFAULT_SNAP,
      scale: 1,
      outlineAt: () => null,
      startGesture: () => false,
    },
  })
}

/** 验证样式表变更时画布节点立即同步刷新。 */
describe('改样式，画布当场跟着变', () => {
  /** 验证更新样式表属性后无需重挂即可反映新样式。 */
  it('换一份新的样式表就重画，不必重挂', async () => {
    const wrapper = mountLayer([styleOf('改之前')])
    expect(wrapper.text()).toContain('改之前')

    await wrapper.setProps({ nodeStyles: [styleOf('改之后')] })

    expect(wrapper.text()).toContain('改之后')
    expect(wrapper.text()).not.toContain('改之前')
  })

  /** 验证处于选中态的节点同样随样式表更新。 */
  it('选中着的那个节点也照样跟着变', async () => {
    const wrapper = mountLayer([styleOf('改之前')])

    await wrapper.setProps({ nodeStyles: [styleOf('选中也变')] })

    expect(wrapper.text()).toContain('选中也变')
  })
})

/** 验证编辑内置样式时在文档中记录同 ID 覆盖项。 */
describe('改内置样式 = 文档里落一份同 id 的覆盖', () => {
  /** 验证覆盖内置样式不修改预置库数据。 */
  it('文档里多出一条同 id 的，预置库那份不动', () => {
    const clean = normalizeTwin2dConfig({})
    const next = updateNodeStyle(clean, BUILTIN, { name: '我改的' })

    expect(next.styles.map((style) => style.id)).toEqual([BUILTIN.id])
    expect(TWIN_2D_BUILTIN_NODE_STYLES[0]?.name).toBe(BUILTIN.name)
  })

  /** 验证样式解析优先采用文档内的覆盖定义。 */
  it('画布解析样式时同 id 以文档为准，于是那一改立刻画得出来', () => {
    const clean = normalizeTwin2dConfig({})
    const next = updateNodeStyle(clean, BUILTIN, { name: '我改的' })

    expect(twin2dStyleResolver(next)(BUILTIN.id)?.name).toBe('我改的')
    expect(twin2dNodeStyleOf(next, BUILTIN.id)?.name).toBe('我改的')
  })

  /** 验证样式面板与画布复用同一份样式解析结果。 */
  it('样式面与画布解析出来的是同一份，不许各查各的表', () => {
    const next = updateNodeStyle(CONFIG, styleOf('改之前'), { name: '同一份' })

    expect(twin2dNodeStyleOf(next, 'st')).toEqual(
      twin2dStyleResolver(next)('st'),
    )
  })
})
