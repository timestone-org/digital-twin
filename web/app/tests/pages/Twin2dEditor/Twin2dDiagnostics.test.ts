/**
 * @fileoverview 诊断面板契约测试，覆盖配置问题渲染、严重度区分、原始配置校验与问题跳转。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import Twin2dDiagnostics from '@/pages/Twin2dEditor/components/Twin2dDiagnostics.vue'

// 包含多种问题类型与两档严重度的测试原始配置
const BROKEN = {
  canvas: { width: 400, height: 200 },
  styles: [
    {
      id: 'st',
      prims: [{ id: 'p1', kind: 'ico', src: { kind: 'sprite', id: 'ghost' } }],
    },
  ],
  nodes: [
    {
      id: 'n1',
      styleId: 'st',
      x: 10,
      y: 10,
      patch: { ghostPrim: { hidden: true } },
    },
    { id: 'n2', styleId: 'no-such-style', x: 40, y: 40 },
    { styleId: 'st', x: 70, y: 70 },
  ],
  edges: [
    {
      id: 'e1',
      from: { nodeId: 'n1' },
      to: { nodeId: 'n2' },
      waypoints: [{ x: -80, y: 20 }],
    },
  ],
}

/**
 * 挂载诊断面板组件。
 * @param config 待诊断的原始配置对象
 */
function mountPanel(config: unknown = BROKEN) {
  return mount(Twin2dDiagnostics, { props: { config } })
}

/** 诊断面板组件包装器类型。 */
type Wrapper = ReturnType<typeof mountPanel>

/**
 * 按问题代码查找对应诊断行，缺失时抛出错误。
 * @param wrapper 已挂载的组件包装器
 * @param code 问题代码
 */
function rowOf(wrapper: Wrapper, code: string) {
  const row = wrapper
    .findAll('[data-test="diagnostics-row"]')
    .find((item) => item.attributes('data-code') === code)
  if (row === undefined) throw new Error(`缺少 ${code} 这一条`)
  return row
}

/**
 * 收集当前渲染的所有诊断行问题代码。
 * @param wrapper 已挂载的组件包装器
 */
function codesOf(wrapper: Wrapper): string[] {
  return wrapper
    .findAll('[data-test="diagnostics-row"]')
    .map((row) => row.attributes('data-code') ?? '')
}

/** 验证诊断面板的列表渲染、空态与严重度区分。 */
describe('渲染', () => {
  /** 验证无配置问题时展示空态文案。 */
  it('没有问题时给一句话，不是一片空白', () => {
    const wrapper = mountPanel({})

    expect(wrapper.find('[data-test="diagnostics-empty"]').text()).toContain(
      '没有发现配置问题',
    )
    expect(wrapper.findAll('[data-test="diagnostics-row"]')).toHaveLength(0)
  })

  /** 验证全部问题逐条渲染为独立诊断行。 */
  it('每条问题各占一行', () => {
    expect(codesOf(mountPanel())).toEqual([
      'dangling-style',
      'dangling-prim',
      'waypoint-out-of-canvas',
      'dropped-node',
      'dangling-sprite',
    ])
  })

  /** 验证诊断行包含问题短标签、字段路径与后果说明。 */
  it('一条问题读得出短标签、字段路径与后果', () => {
    const row = rowOf(mountPanel(), 'dangling-style')

    expect(row.text()).toContain('样式找不到')
    expect(row.get('[data-test="diagnostics-at"]').text()).toBe(
      'nodes[1].styleId',
    )
    expect(row.text()).toContain('无法显示')
  })

  /** 验证错误与警告两档在属性、图标与颜色上均作区分。 */
  it('两档严重度的档位、图标与色三处都不一样', () => {
    const wrapper = mountPanel()
    const bad = rowOf(wrapper, 'dangling-style')
    const soft = rowOf(wrapper, 'waypoint-out-of-canvas')

    expect(bad.attributes('data-level')).toBe('error')
    expect(soft.attributes('data-level')).toBe('warn')
    expect(bad.get('.dt-icon').html()).not.toBe(soft.get('.dt-icon').html())
    expect(bad.html()).toContain('text-state-danger')
    expect(soft.html()).toContain('text-state-warning')
  })

  /** 验证每条诊断行都渲染出警示图标。 */
  it('每一行都真的画出了那个警示图标', () => {
    const rows = mountPanel().findAll('[data-test="diagnostics-row"]')

    expect(rows.every((row) => row.find('.dt-icon').exists())).toBe(true)
  })

  /** 验证表头展示问题总数及各严重度计数。 */
  it('表头报总数，并按档各报一个数', () => {
    const wrapper = mountPanel()

    expect(wrapper.get('[data-test="diagnostics-total"]').text()).toBe(
      '5 条问题',
    )
    expect(wrapper.text()).toContain('画不出来 3')
    expect(wrapper.text()).toContain('与配置不符 2')
  })

  /** 验证诊断行悬浮提示同时包含路径与后果说明。 */
  it('整行的悬浮提示带上路径与后果', () => {
    expect(rowOf(mountPanel(), 'dropped-node').attributes('title')).toBe(
      'nodes[2]：节点缺少有效 ID，将忽略此节点。',
    )
  })
})

/** 验证诊断面板基于原始配置检测问题并容错非对象输入。 */
describe('吃的是原始 config', () => {
  /** 验证传入归一化结果时会丢失仅存在于原始配置的问题项。 */
  it('喂归一化后的配置进来，被丢掉的那一族就此消失', () => {
    const codes = codesOf(mountPanel(normalizeTwin2dConfig(BROKEN)))

    expect(codes).not.toContain('dropped-node')
    expect(codes).not.toContain('dangling-sprite')
    expect(codes).toContain('dangling-style')
  })

  /** 验证非对象配置输入不抛出异常并呈现空态。 */
  it('压根不是对象时不炸，只是一条问题都没有', () => {
    const wrapper = mountPanel('这不是一份配置')

    expect(wrapper.find('[data-test="diagnostics-empty"]').exists()).toBe(true)
  })
})

/** 验证点击诊断行时的实体跳转与不可跳转保护。 */
describe('点一条跳过去', () => {
  /** 验证悬空样式问题跳转至对应节点。 */
  it('悬空样式跳到那个节点', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'dangling-style').trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([
      { kind: 'nodes', id: 'n2' },
    ])
  })

  /** 验证失效覆盖补丁跳转至所属节点。 */
  it('落空的覆盖补丁跳到写着它的那个节点', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'dangling-prim').trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([
      { kind: 'nodes', id: 'n1' },
    ])
  })

  /** 验证越界拐点跳转至所属连线。 */
  it('画布外的拐点跳到那条连线', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'waypoint-out-of-canvas').trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([
      { kind: 'edges', id: 'e1' },
    ])
  })

  /** 验证图元引用问题跳转至所属样式。 */
  it('图元树里的问题跳到那份样式', async () => {
    const wrapper = mountPanel()

    await rowOf(wrapper, 'dangling-sprite').trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual([
      { kind: 'styles', id: 'st' },
    ])
  })

  /** 验证已被丢弃条目对应的诊断行禁用且不发出选中事件。 */
  it('被整条丢掉的那条不可点', async () => {
    const wrapper = mountPanel()
    const row = rowOf(wrapper, 'dropped-node')

    expect(row.attributes('disabled')).toBeDefined()
    await row.trigger('click')

    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证数组中非对象条目对应的诊断行禁用。 */
  it('数组里混进来的非对象那一条同样不可点', async () => {
    const wrapper = mountPanel({ ...BROKEN, nodes: ['这不是一个节点'] })
    const row = rowOf(wrapper, 'dropped-node')

    expect(row.attributes('disabled')).toBeDefined()
    await row.trigger('click')

    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证原始与归一化下标错位时禁用跳转。 */
  it('下标在两族之间对不上时那一行不可点', async () => {
    const shifted = {
      ...BROKEN,
      nodes: [{ styleId: 'st' }, ...BROKEN.nodes.slice(0, 2)],
    }
    const wrapper = mountPanel(shifted)

    await rowOf(wrapper, 'dangling-style').trigger('click')

    expect(wrapper.emitted('select')).toBeUndefined()
  })
})

/** 验证载入阶段被丢弃条目的单独展示。 */
describe('载入时丢掉的那一族', () => {
  /** 验证载入丢弃条目不可点击并提示保存后将永久消失。 */
  it('另行列出、不可点，话里说清保存后就没了', () => {
    const wrapper = mount(Twin2dDiagnostics, {
      props: {
        config: normalizeTwin2dConfig({}),
        loadDrops: [
          {
            level: 'warn',
            code: 'dropped-node',
            message: '这个节点没写 id，整条会被丢掉',
            at: 'nodes[0]',
          },
        ],
      },
    })

    const row = rowOf(wrapper, 'dropped-node')
    expect(row.attributes('disabled')).toBeDefined()
    expect(row.text()).toContain('保存后将永久消失')
    expect(wrapper.get('[data-test="diagnostics-total"]').text()).toContain('1')
  })
})
