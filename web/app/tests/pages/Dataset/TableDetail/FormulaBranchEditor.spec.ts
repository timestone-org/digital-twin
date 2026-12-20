/**
 * @fileoverview 分段公式编辑器的功能契约测试，覆盖草稿展开、受控变更、增删排序、插入落点跟踪与焦点保持。
 */
import { afterEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

import FormulaBranchEditor from '@/pages/Dataset/TableDetail/components/FormulaBranchEditor.vue'
import type { BranchDraft } from '@/pages/Dataset/TableDetail/scripts/formulaText'

// 默认分支草稿测试数据
const DRAFT: BranchDraft = {
  arms: [
    { cond: '{a} > 8', value: '2' },
    { cond: '{a} > 6', value: '1' },
  ],
  otherwise: '0',
  form: 'IFS',
}

enableAutoUnmount(afterEach)

/**
 * 挂载分段公式编辑器组件。
 * @param draft 传入的分支草稿数据
 */
function open(draft: BranchDraft = DRAFT) {
  return mount(FormulaBranchEditor, { props: { draft } })
}

/** 分段编辑器组件包装器类型。 */
type Editor = ReturnType<typeof open>

/**
 * 读取组件最近一次向外抛出的草稿对象。
 * @param wrapper 编辑器组件包装器
 */
function lastDraft(wrapper: Editor): BranchDraft | undefined {
  const events = wrapper.emitted('change')
  const payload = events?.[events.length - 1]?.[0]
  return payload as BranchDraft | undefined
}

/**
 * 点击指定无障碍标签的按钮并等待更新。
 * @param wrapper 编辑器组件包装器
 * @param label 目标按钮的 aria-label
 */
async function clickLabelled(wrapper: Editor, label: string): Promise<void> {
  const button = wrapper
    .findAll('button')
    .find((one) => one.attributes('aria-label') === label)
  if (button === undefined) throw new Error(`没有「${label}」这个按钮`)
  await button.trigger('click')
  await flushPromises()
}

/** 校验分支草稿渲染为输入格与操作按钮边界。 */
describe('铺开', () => {
  /** 验证每个分支渲染条件与结果两格，兜底渲染一格。 */
  it('每一档两格，兜底只有一格', () => {
    const boxes = open().findAll('textarea')
    expect(boxes.map((one) => one.element.value)).toEqual([
      '{a} > 8',
      '2',
      '{a} > 6',
      '1',
      '0',
    ])
  })

  /** 验证首档禁用上移且末档禁用下移。 */
  it('第一档不能上移、最后一档不能下移', () => {
    const wrapper = open()
    const up = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '第 1 档上移')
    const down = wrapper
      .findAll('button')
      .find((one) => one.attributes('aria-label') === '第 2 档下移')
    expect(up?.attributes('disabled')).toBeDefined()
    expect(down?.attributes('disabled')).toBeDefined()
  })

  /** 验证兜底分支不提供增删与排序按钮。 */
  it('⚠ 兜底那一档没有增删移：它不是「条件恒真的一档」', () => {
    const labels = open()
      .findAll('button')
      .map((one) => one.attributes('aria-label') ?? '')
    expect(labels.filter((one) => one.includes('第 3 档'))).toEqual([])
  })
})

/** 校验分段编辑器的受控更新与分支增删移行为。 */
describe('受控', () => {
  /** 验证编辑任意输入格后抛出完整草稿。 */
  it('改一格就把整份草稿抛上去，本地不留副本', async () => {
    const wrapper = open()
    await wrapper.findAll('textarea')[1]?.setValue('9')
    expect(lastDraft(wrapper)).toEqual({
      arms: [
        { cond: '{a} > 8', value: '9' },
        { cond: '{a} > 6', value: '1' },
      ],
      otherwise: '0',
      form: 'IFS',
    })
  })

  /** 验证更新草稿时保留原有分支表达式形态。 */
  it('拼回时保留原本的 IF / IFS 写法', async () => {
    const wrapper = open()
    await wrapper.findAll('textarea')[4]?.setValue('-1')
    expect(lastDraft(wrapper)?.form).toBe('IFS')
  })

  /** 验证新增分支追加在现有分支末尾。 */
  it('加一档追加在末尾', async () => {
    const wrapper = open()
    const add = wrapper
      .findAll('button')
      .find((one) => one.text().trim() === '加一个分支')
    await add?.trigger('click')
    expect(lastDraft(wrapper)?.arms).toHaveLength(3)
    expect(lastDraft(wrapper)?.arms[2]).toEqual({ cond: '', value: '' })
  })

  /** 验证删除分支不影响兜底结果。 */
  it('删一档只删那一档，兜底不动', async () => {
    const wrapper = open()
    await clickLabelled(wrapper, '删除第 1 档')
    expect(lastDraft(wrapper)?.arms).toEqual([{ cond: '{a} > 6', value: '1' }])
    expect(lastDraft(wrapper)?.otherwise).toBe('0')
  })

  /** 验证上移操作交换相邻分支的判定顺序。 */
  it('⚠ 顺序即语义：上下移换的是「第一个成立的是哪一档」', async () => {
    const wrapper = open()
    await clickLabelled(wrapper, '第 2 档上移')
    expect(lastDraft(wrapper)?.arms.map((one) => one.cond)).toEqual([
      '{a} > 6',
      '{a} > 8',
    ])
  })
})

/** 校验外部片段插入时的目标格位与选区透传。 */
describe('插入落点', () => {
  /** 验证未聚焦任何输入格时默认插入第一档条件。 */
  it('谁都没聚焦过时插进第一档的条件，而不是静默丢掉', async () => {
    const wrapper = open()
    await wrapper.vm.insert('{x}', 3)
    expect(lastDraft(wrapper)?.arms[0]?.cond).toBe('{x}{a} > 8')
  })

  /** 验证插入片段落在最近聚焦的输入格及选区。 */
  it('插进最近聚焦的那一格', async () => {
    const wrapper = open()
    const box = wrapper.findAll('textarea')[3]
    box?.element.setSelectionRange(0, 1)
    await box?.trigger('select')
    await wrapper.vm.insert('{x}', 3)
    expect(lastDraft(wrapper)?.arms[1]?.value).toBe('{x}')
  })

  /** 验证删除聚焦分支后插入落点回退到第一档。 */
  it('⚠ 删掉聚焦的那一档之后，插入退回第一档而不是落进别人家', async () => {
    const wrapper = open()
    const box = wrapper.findAll('textarea')[2]
    box?.element.setSelectionRange(0, 0)
    await box?.trigger('select')
    await clickLabelled(wrapper, '删除第 2 档')
    await wrapper.setProps({
      draft: {
        arms: [DRAFT.arms[0] ?? { cond: '', value: '' }],
        otherwise: '0',
        form: 'IFS',
      },
    })
    await wrapper.vm.insert('{x}', 3)
    expect(lastDraft(wrapper)?.arms[0]?.cond).toBe('{x}{a} > 8')
  })

  /** 验证向外暴露当前选中的文本片段。 */
  it('当前选中的文本要透出去：工具箱据此决定套住还是插入', async () => {
    const wrapper = open()
    const box = wrapper.findAll('textarea')[0]
    box?.element.setSelectionRange(0, 3)
    await box?.trigger('select')
    expect(wrapper.vm.selection).toBe('{a}')
  })

  /** 验证无条件分支时插入片段落在兜底格。 */
  it('一档都没有时插进兜底那一格', async () => {
    const wrapper = open({ arms: [], otherwise: '{a}', form: 'IF' })
    await wrapper.vm.insert(' + {b}', 6)
    expect(lastDraft(wrapper)?.otherwise).toBe(' + {b}{a}')
  })
})

/** 校验分支重排后的输入焦点跟随行为。 */
describe('增删移之后焦点跟着那一档走', () => {
  /** 验证上移当前聚焦分支后焦点随内容移至新位置。 */
  it('⚠ 上移聚焦的那一档，焦点跟到它的新位置，而不是留在原处那一格', async () => {
    const wrapper = mount(FormulaBranchEditor, {
      props: { draft: DRAFT },
      attachTo: document.body,
    })
    const box = wrapper.findAll('textarea')[2]
    if (box === undefined) throw new Error('第 2 档的条件格不存在')
    box.element.focus()
    await box.trigger('focus')
    await clickLabelled(wrapper, '第 2 档上移')
    const moved = lastDraft(wrapper)
    if (moved === undefined) throw new Error('上移没有抛出草稿')
    await wrapper.setProps({ draft: moved })
    await flushPromises()
    const focused = document.activeElement
    expect(focused).toBeInstanceOf(HTMLTextAreaElement)
    expect(focused instanceof HTMLTextAreaElement ? focused.value : '').toBe(
      '{a} > 6',
    )
    expect(focused?.getAttribute('aria-label')).toBe('第 1 档的条件')
  })
})
