/**
 * @fileoverview 知识库范围选择器组件的交互与边界行为测试。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import type { KnowledgeChatScopeBase } from '@dt/contracts'
import { DtCheckbox } from '@dt/ui'

import type { KnowledgeBase } from '@/api/knowledge'
import ChatScopePicker from '@/pages/KnowledgeChat/components/ChatScopePicker.vue'

/**
 * 构造示例知识库对象。
 * @param id 知识库标识
 * @param name 知识库名称
 */
function baseOf(id: string, name: string): KnowledgeBase {
  return {
    id,
    name,
    description: '',
    strategy: 'hybrid',
    embeddingModel: null,
    dimensions: null,
    documentCount: 0,
    createdAt: '',
  }
}

const BASES = [baseOf('b1', '手册库'), baseOf('b2', '规程库')] // 示例知识库列表

enableAutoUnmount(afterEach)

afterEach(() => {
  document.body.innerHTML = ''
})

/**
 * 挂载范围选择器组件。
 * @param scope 当前检索范围
 * @param disabled 是否禁用选择
 */
function render(
  scope: KnowledgeChatScopeBase[] | null,
  disabled = false,
): VueWrapper {
  return mount(ChatScopePicker, {
    props: { bases: BASES, scope, disabled },
    attachTo: document.body,
  })
}

/**
 * 展开范围选择面板。
 * @param wrapper 组件包装器
 */
async function open(wrapper: VueWrapper): Promise<void> {
  await wrapper.get('button.chat-scope__trigger').trigger('click')
}

/**
 * 按标签文本查找对应的复选框。
 * @param label 选项标签文本
 */
function boxByLabel(label: string): HTMLInputElement {
  const found = [...document.querySelectorAll('label')].find((node) =>
    node.textContent?.includes(label),
  )
  const box = found?.querySelector('input[type="checkbox"]')
  if (!(box instanceof HTMLInputElement)) {
    throw new Error(`面板里没有「${label}」`)
  }
  return box
}

/**
 * 读取组件发出的范围变更事件参数列表。
 * @param wrapper 组件包装器
 */
function emitted(wrapper: VueWrapper): unknown[][] {
  return wrapper.emitted('change') ?? []
}

/** 触发器展示与禁用状态相关测试。 */
describe('触发器', () => {
  /** 验证不限范围时触发器显示全部知识库。 */
  it('默认写「全部知识库」', () => {
    const wrapper = render(null)

    expect(wrapper.get('button.chat-scope__trigger').text()).toContain(
      '全部知识库',
    )
  })

  /** 验证选中单个知识库时触发器显示对应名称。 */
  it('收窄之后写选中的那个库', () => {
    const wrapper = render([
      { base_id: 'b1', name: '手册库', is_missing: false },
    ])

    expect(wrapper.get('button.chat-scope__trigger').text()).toContain('手册库')
  })

  /** 验证禁用状态下触发器不可操作。 */
  it('⚠ 回合跑着时禁掉：改了这一轮已经发出去的工具还按旧范围跑', () => {
    const wrapper = render(null, true)

    expect(
      wrapper.get('button.chat-scope__trigger').attributes('disabled'),
    ).toBeDefined()
  })
})

/** 面板内勾选交互相关测试。 */
describe('面板里勾选', () => {
  /** 验证不限范围时全部选项均处于勾选状态。 */
  it('不限库时每个库都是勾上的', async () => {
    const wrapper = render(null)

    await open(wrapper)

    expect(boxByLabel('手册库').checked).toBe(true)
    expect(boxByLabel('全部知识库').checked).toBe(true)
  })

  /** 验证取消单个知识库后发出剩余知识库标识列表。 */
  it('取消一个库，发出去的是剩下那几个的 id', async () => {
    const wrapper = render(null)
    await open(wrapper)

    boxByLabel('手册库').click()

    expect(emitted(wrapper)[0]).toEqual([['b2']])
  })

  /** 验证选择全部知识库时发出空范围表示不限制。 */
  it('点「全部知识库」发的是 null 而不是全部 id', async () => {
    const wrapper = render([
      { base_id: 'b1', name: '手册库', is_missing: false },
    ])
    await open(wrapper)

    boxByLabel('全部知识库').click()

    expect(emitted(wrapper)[0]).toEqual([null])
  })

  /** 验证仅剩一个已选知识库时禁用该复选框以防清空。 */
  it('⚠ 只剩一个勾时禁掉它：清空不许变成「全部」', async () => {
    const wrapper = render([
      { base_id: 'b1', name: '手册库', is_missing: false },
    ])

    await open(wrapper)

    expect(boxByLabel('手册库').disabled).toBe(true)
    expect(boxByLabel('规程库').disabled).toBe(false)
  })

  /** 验证范围中已删除的知识库仍保留展示并标注状态。 */
  it('⚠ 范围里被删掉的库照样列出来：抹掉等于替他把边界改宽', async () => {
    const wrapper = render([
      { base_id: 'b1', name: '手册库', is_missing: false },
      { base_id: 'b9', name: '', is_missing: true },
    ])

    await open(wrapper)

    expect(document.body.textContent).toContain('已不存在')
    expect(document.body.textContent).toContain('b9')
  })

  /** 验证无可用知识库时展示空态提示。 */
  it('一个库都没有时说清这套部署还没建过库', async () => {
    const wrapper = mount(ChatScopePicker, {
      props: { bases: [], scope: null, disabled: false },
      attachTo: document.body,
    })

    await open(wrapper)

    expect(document.body.textContent).toContain('暂无可用知识库')
  })
})

/** 跨页范围选择相关测试。 */
describe('首次跨页范围选择', () => {
  /** 验证分页展示大量知识库且跨页勾选不影响既有选择。 */
  it('101库只渲染20个，点击第6页可选择最早库而不改变其它库范围', async () => {
    const bases = Array.from({ length: 101 }, (_, id) =>
      baseOf(`b${id}`, `库${id}`),
    )
    const wrapper = mount(ChatScopePicker, {
      props: {
        bases,
        scope: [{ base_id: 'b0', name: '库0', is_missing: false }],
        disabled: false,
      },
      attachTo: document.body,
    })
    await open(wrapper)
    expect(document.querySelectorAll('.chat-scope__list li')).toHaveLength(20)
    const lastPage = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '6',
    )
    if (lastPage === undefined) throw new Error('第6页入口缺失')
    lastPage.click()
    await wrapper.vm.$nextTick()
    expect(document.querySelectorAll('.chat-scope__list li')).toHaveLength(1)
    boxByLabel('库100').click()
    expect(emitted(wrapper)).toEqual([[['b0', 'b100']]])
  })
  /** 验证知识库数量减少时自动回退至有效分页。 */
  it('5000库保持有界渲染，减少库数后夹回有效页', async () => {
    const bases = Array.from({ length: 5000 }, (_, id) =>
      baseOf(`b${id}`, `库${id}`),
    )
    const wrapper = mount(ChatScopePicker, {
      props: { bases, scope: null, disabled: false },
      attachTo: document.body,
    })
    await open(wrapper)
    expect(document.querySelectorAll('.chat-scope__list li')).toHaveLength(20)
    const lastPage = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '250',
    )
    if (lastPage === undefined) throw new Error('末页入口缺失')
    lastPage.click()
    await wrapper.vm.$nextTick()
    await wrapper.setProps({ bases: BASES })
    expect(document.querySelectorAll('.chat-scope__list li')).toHaveLength(2)
  })

  /** 验证知识库超过 21 个时从全部范围勾选单个库直接发出单库范围并提示上限。 */
  it('存在 22 个知识库且当前为全部范围时勾选单个库发出单元素范围', async () => {
    const bases22 = Array.from({ length: 22 }, (_, id) =>
      baseOf(`b${id}`, `库${id}`),
    )
    const wrapper = mount(ChatScopePicker, {
      props: { bases: bases22, scope: null, disabled: false },
      attachTo: document.body,
    })

    await open(wrapper)

    expect(boxByLabel('库0').checked).toBe(false)
    expect(document.body.textContent).toContain('最多限定 20 个知识库')
    boxByLabel('库0').click()
    expect(emitted(wrapper)).toEqual([[['b0']]])
  })

  /** 验证选满 20 个知识库后未选项被禁用、已选项仍可取消并展示上限提示。 */
  it('选满 20 个知识库后跨页未选项禁用且已选项仍可取消', async () => {
    const bases22 = Array.from({ length: 22 }, (_, id) =>
      baseOf(`b${id}`, `库${id}`),
    )
    const scope20: KnowledgeChatScopeBase[] = Array.from(
      { length: 20 },
      (_, id) => ({
        base_id: `b${id}`,
        name: `库${id}`,
        is_missing: false,
      }),
    )
    const wrapper = mount(ChatScopePicker, {
      props: { bases: bases22, scope: scope20, disabled: false },
      attachTo: document.body,
    })

    await open(wrapper)

    expect(document.body.textContent).toContain('最多限定 20 个知识库')
    expect(boxByLabel('库0').disabled).toBe(false)
    const page2 = [...document.querySelectorAll('button')].find(
      (button) => button.textContent?.trim() === '2',
    )
    if (page2 === undefined) throw new Error('第2页入口缺失')
    page2.click()
    await wrapper.vm.$nextTick()
    expect(boxByLabel('库20').disabled).toBe(true)
    expect(boxByLabel('库21').disabled).toBe(true)
    boxByLabel('库20').click()
    wrapper
      .findAllComponents(DtCheckbox)
      .find((item) => item.props('label') === '库20')
      ?.vm.$emit('update:modelValue', true)
    expect(emitted(wrapper)).toEqual([])
  })

  /** 验证已选范围含已删除库且总数达 20 时仍禁用其他未选知识库。 */
  it('19 个现存库加 1 个已删库已达 20 上限时禁用其余未选库', async () => {
    const bases22 = Array.from({ length: 22 }, (_, id) =>
      baseOf(`b${id}`, `库${id}`),
    )
    const scopeWithMissing: KnowledgeChatScopeBase[] = [
      ...Array.from({ length: 19 }, (_, id) => ({
        base_id: `b${id}`,
        name: `库${id}`,
        is_missing: false,
      })),
      { base_id: 'gone-1', name: '已删库', is_missing: true },
    ]
    const wrapper = mount(ChatScopePicker, {
      props: { bases: bases22, scope: scopeWithMissing, disabled: false },
      attachTo: document.body,
    })

    await open(wrapper)

    expect(boxByLabel('库19').disabled).toBe(true)
    expect(boxByLabel('库0').disabled).toBe(false)
  })
})
