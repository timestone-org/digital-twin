/**
 * @fileoverview 节点标签列表契约测试，覆盖自由键值对的增改删、长度截断与合并段事件。
 */
import { TWIN_2D_MAX_TAG_LENGTH } from '@dt/twin2d'
import { DtButton } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NodeTagList from '@/pages/Twin2dEditor/components/inspector/NodeTagList.vue'

/**
 * 挂载节点标签列表组件。
 * @param tags 初始标签字典
 */
function mountList(tags: Readonly<Record<string, string>> = {}) {
  return mount(NodeTagList, { props: { modelValue: tags } })
}

/** 节点标签列表挂载包装类型。 */
type Wrapper = ReturnType<typeof mountList>

/**
 * 获取最后一次提交的标签表与合并键。
 * @param wrapper 挂好的面板
 */
function lastUpdate(
  wrapper: Wrapper,
): [Readonly<Record<string, string>>, string | null] {
  const events = wrapper.emitted('update')
  if (!events?.length) throw new Error('没有写回标签')
  const last = events[events.length - 1]
  return [
    last?.[0] as Readonly<Record<string, string>>,
    last?.[1] as string | null,
  ]
}

/** 验证既有标签的编辑、截断与删除行为。 */
describe('改与删', () => {
  /** 验证无标签时显示空态提示。 */
  it('没有标签时给一行空态', () => {
    expect(mountList().find('[data-test="tag-empty"]').exists()).toBe(true)
  })

  /** 验证全部已有标签键逐条展示。 */
  it('在册的键逐条摆出来', () => {
    const wrapper = mountList({ subtype: 'solar', line: 'A' })

    expect(wrapper.find('[data-test="tag-row-subtype"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="tag-row-line"]').exists()).toBe(true)
  })

  /** 验证修改标签值携带对应合并键。 */
  it('改值逐键并成一帧，键钉在这一条标签上', async () => {
    const wrapper = mountList({ subtype: 'sol' })

    await wrapper.find('input[data-test="tag-value-subtype"]').setValue('solar')

    expect(lastUpdate(wrapper)).toEqual([{ subtype: 'solar' }, 'tag:subtype'])
  })

  /** 验证修改标签值保留首尾空白。 */
  it('改值不 trim', async () => {
    const wrapper = mountList({ line: 'A' })

    await wrapper.find('input[data-test="tag-value-line"]').setValue('A ')

    expect(lastUpdate(wrapper)[0]).toEqual({ line: 'A ' })
  })

  /** 验证标签值超过上限时自动截断。 */
  it('值截到长度上限', async () => {
    const wrapper = mountList({ line: '' })

    await wrapper
      .find('input[data-test="tag-value-line"]')
      .setValue('x'.repeat(TWIN_2D_MAX_TAG_LENGTH + 5))

    expect(lastUpdate(wrapper)[0]['line']).toHaveLength(TWIN_2D_MAX_TAG_LENGTH)
  })

  /** 验证删除标签仅移除目标并保持其余顺序。 */
  it('删一条只删那一条，其余顺序不变', async () => {
    const wrapper = mountList({ subtype: 'solar', line: 'A', zone: 'B' })

    await wrapper.find('[data-test="tag-remove-line"]').trigger('click')

    const [next, mergeKey] = lastUpdate(wrapper)
    expect(Object.keys(next)).toEqual(['subtype', 'zone'])
    expect(mergeKey).toBeNull()
  })

  /** 验证标签行失焦触发断段事件。 */
  it('焦点离开就断段', async () => {
    const wrapper = mountList({ line: 'A' })

    await wrapper.find('[data-test="tag-row-line"]').trigger('focusout')

    expect(wrapper.emitted('blur')).toHaveLength(1)
  })
})

/** 验证新增标签的校验、格式化与提交行为。 */
describe('新增一条', () => {
  /** 验证空键名时禁用新增按钮。 */
  it('键空着时加不了', async () => {
    const wrapper = mountList()

    await wrapper.find('input[data-test="tag-new-value"]').setValue('solar')

    expect(
      wrapper.find('[data-test="tag-add"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证键名重复时禁用新增按钮。 */
  it('键与在册的重名时加不了', async () => {
    const wrapper = mountList({ subtype: 'solar' })

    await wrapper.find('input[data-test="tag-new-key"]').setValue('subtype')

    expect(
      wrapper.find('[data-test="tag-add"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证原型属性同名键名可正常新增。 */
  it('键叫 toString 也加得进去', async () => {
    const wrapper = mountList()

    await wrapper.find('input[data-test="tag-new-key"]').setValue('toString')
    await wrapper.find('[data-test="tag-add"]').trigger('click')

    expect(lastUpdate(wrapper)[0]).toEqual({ toString: '' })
  })

  /** 验证新增键名去除首尾空白并按上限截断。 */
  it('键落地时 trim 并截到长度上限', async () => {
    const wrapper = mountList()

    await wrapper
      .find('input[data-test="tag-new-key"]')
      .setValue(`  ${'k'.repeat(TWIN_2D_MAX_TAG_LENGTH + 3)}  `)
    await wrapper.find('input[data-test="tag-new-value"]').setValue('v')
    await wrapper.find('[data-test="tag-add"]').trigger('click')

    const keys = Object.keys(lastUpdate(wrapper)[0])
    expect(keys).toEqual(['k'.repeat(TWIN_2D_MAX_TAG_LENGTH)])
  })

  /** 验证禁用状态下程序派发点击不提交变更。 */
  it('加不了的时候程序派发一次点击也不写回', () => {
    const wrapper = mountList()
    const add = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.attributes('data-test') === 'tag-add')
    if (add === undefined) throw new Error('没有新增键')

    add.vm.$emit('click', new MouseEvent('click'))

    expect(wrapper.emitted('update')).toBeUndefined()
  })

  /** 验证新增完成后清空输入框。 */
  it('加完清空那两个框', async () => {
    const wrapper = mountList()

    await wrapper.find('input[data-test="tag-new-key"]').setValue('zone')
    await wrapper.find('input[data-test="tag-new-value"]').setValue('B')
    await wrapper.find('[data-test="tag-add"]').trigger('click')

    const keyBox = wrapper.find<HTMLInputElement>(
      'input[data-test="tag-new-key"]',
    )
    expect(keyBox.element.value).toBe('')
  })

  /** 验证新增操作独立提交不带合并键。 */
  it('新增落成一步一帧，不并进任何一段', async () => {
    const wrapper = mountList({ subtype: 'solar' })

    await wrapper.find('input[data-test="tag-new-key"]').setValue('zone')
    await wrapper.find('[data-test="tag-add"]').trigger('click')

    expect(lastUpdate(wrapper)).toEqual([{ subtype: 'solar', zone: '' }, null])
  })
})
