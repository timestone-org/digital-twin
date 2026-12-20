/** @fileoverview 能量流锚点路径编辑器的有效点数提示、增删调序与显示名测试。 */
import type { TwinAnchor } from '@dt/twin-config'
import { ALWAYS_VISIBLE } from '@dt/twin-config'
import { DtSelect } from '@dt/ui'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import AnchorPathField from '@/pages/TwinEditor/components/fields/AnchorPathField.vue'

/**
 * 构造测试用锚点对象。
 * @param id 锚点 ID
 * @param name 锚点名称
 */
function anchorOf(id: string, name: string): TwinAnchor {
  return {
    id,
    name,
    position: [0, 0, 0],
    label: '',
    unit: '',
    decimals: null,
    visibility: ALWAYS_VISIBLE,
  }
}

// 测试用锚点列表
const ANCHORS: TwinAnchor[] = [
  anchorOf('a1', '进水口'),
  anchorOf('a2', '出水口'),
  anchorOf('a3', ''),
]

/**
 * 挂载锚点路径编辑组件。
 * @param modelValue 初始锚点 ID 列表
 * @param anchors 可选锚点列表
 */
function mountField(modelValue: string[], anchors: TwinAnchor[] = ANCHORS) {
  return mount(AnchorPathField, { props: { modelValue, anchors } })
}

/** 锚点路径编辑器测试挂载包装类型。 */
type Wrapper = ReturnType<typeof mountField>

/**
 * 读取首次写回的路径 ID 列表。
 * @param wrapper 组件挂载包装
 */
function written(wrapper: Wrapper): string[] {
  const events = wrapper.emitted('update:modelValue')
  if (!events?.[0]) throw new Error('没有写回路径')
  return events[0][0] as string[]
}

/**
 * 查找指定行的操作按钮。
 * @param wrapper 组件挂载包装
 * @param label 按钮无障碍标签
 * @param index 行索引
 */
function rowButton(wrapper: Wrapper, label: string, index: number) {
  const found = wrapper.findAll(`button[aria-label="${label}"]`)[index]
  if (!found) throw new Error(`未找到第 ${index} 个「${label}」`)
  return found
}

/**
 * 点击添加按钮将当前选中的锚点追加到路径。
 * @param wrapper 组件挂载包装
 */
async function clickAdd(wrapper: Wrapper): Promise<void> {
  const add = wrapper.findAll('button').find((item) => item.text() === '添加')
  if (!add) throw new Error('未找到添加按钮')
  await add.trigger('click')
}

/** 验证有效路径点不足两个时的提示逻辑。 */
describe('不足两点', () => {
  /** 验证空路径时提示无法绘制能量流。 */
  it('一个点也没有时当场提示画不出来', () => {
    const wrapper = mountField([])

    expect(wrapper.text()).toContain('无法绘制能量流')
  })

  /** 验证单点路径时提示无法绘制能量流。 */
  it('只有一个点时同样提示', () => {
    const wrapper = mountField(['a1'])

    expect(wrapper.text()).toContain('无法绘制能量流')
  })

  /** 验证相邻重复站点合并计数而往返路径有效。 */
  it('紧挨着重复的同一站只算一个点', () => {
    expect(mountField(['a1', 'a1']).text()).toContain('无法绘制能量流')
    expect(mountField(['a1', 'a2', 'a1']).text()).not.toContain(
      '无法绘制能量流',
    )
  })

  /** 验证至少两个不同点时隐藏无法绘制提示。 */
  it('两个点就不再提示', () => {
    const wrapper = mountField(['a1', 'a2'])

    expect(wrapper.text()).not.toContain('无法绘制能量流')
  })

  /** 验证悬空锚点 ID 会报缺失且不计为有效点。 */
  it('悬空的那一段不算可解析的点', () => {
    const wrapper = mountField(['a1', 'ghost'])

    expect(wrapper.text()).toContain('找不到锚点 ghost')
    expect(wrapper.text()).toContain('无法绘制能量流')
  })
})

/** 验证路径点的添加、重复、移动、移除与不可变写回。 */
describe('增删与调序', () => {
  /** 验证添加操作将选中锚点追加至路径末尾。 */
  it('添加把下拉里选中的锚点接在末尾', async () => {
    const wrapper = mountField(['a2'])
    await clickAdd(wrapper)

    expect(written(wrapper)).toEqual(['a2', 'a1'])
  })

  /** 验证允许同一锚点非连续重复出现。 */
  it('同一个锚点可以重复出现（往返、回环靠它）', async () => {
    const wrapper = mountField(['a1', 'a2'])
    const select = wrapper.findComponent(DtSelect)
    await select.setValue('a1')
    await clickAdd(wrapper)

    expect(written(wrapper)).toEqual(['a1', 'a2', 'a1'])
  })

  /** 验证上移操作会交换相邻站点顺序。 */
  it('上移换的是顺序', async () => {
    const wrapper = mountField(['a1', 'a2'])
    await rowButton(wrapper, '上移路径点', 1).trigger('click')

    expect(written(wrapper)).toEqual(['a2', 'a1'])
  })

  /** 验证移除操作仅删除指定下标的站点。 */
  it('移除只去掉那一站，重复项不会被一起删掉', async () => {
    const wrapper = mountField(['a1', 'a2', 'a1'])
    await rowButton(wrapper, '移除路径点', 0).trigger('click')

    expect(written(wrapper)).toEqual(['a2', 'a1'])
  })

  /** 验证首末站点的越界移动按钮处于禁用状态。 */
  it('首站不能上移、末站不能下移', () => {
    const wrapper = mountField(['a1', 'a2'])

    expect(
      rowButton(wrapper, '上移路径点', 0).attributes('disabled'),
    ).toBeDefined()
    expect(
      rowButton(wrapper, '下移路径点', 1).attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证修改路径时不原地修改传入数组。 */
  it('整份换新数组，不就地改 props', async () => {
    const path = ['a1', 'a2']
    const wrapper = mountField(path)
    await rowButton(wrapper, '移除路径点', 0).trigger('click')

    expect(path).toEqual(['a1', 'a2'])
  })
})

/** 验证锚点默认显示名称与空场景空状态。 */
describe('锚点的显示名', () => {
  /** 验证无名称锚点按序号回退展示而非裸 ID。 */
  it('没名字的锚点退回「锚点 N」，不显示裸 id', () => {
    const wrapper = mountField(['a3'])

    expect(wrapper.text()).toContain('锚点 3')
    expect(wrapper.text()).not.toContain('a3')
  })

  /** 验证无可用锚点时展示行内空状态提示。 */
  it('场景里一个锚点都没有时给一句能看的空态', () => {
    const wrapper = mountField([], [])

    const empty = wrapper.get('.dt-empty--inline')
    expect(empty.text()).toContain('请先在场景中添加锚点')
    expect(empty.find('svg').exists()).toBe(false)
  })
})
