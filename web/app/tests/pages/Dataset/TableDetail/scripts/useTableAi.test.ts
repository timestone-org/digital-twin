/**
 * @fileoverview 公式提议采纳、预填清理与页面卸载撤回工作面的契约测试。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref } from 'vue'
import type { DatasetColumn } from '@dt/contracts'

import {
  activeSurface,
  runClientTool,
  __resetSurfaces,
} from '@/features/ai/surfaces'
import {
  useTableAi,
  type TableAi,
} from '@/pages/Dataset/TableDetail/scripts/useTableAi'

/**
 * 构造测试用台账列定义。
 * @param key 列标识
 */
function column(key: string): DatasetColumn {
  return {
    id: `id-${key}`,
    table_id: 't1',
    key,
    name: key,
    unit: null,
    decimals: null,
    data_type: 'number',
    source: 'manual',
    agg: 'last',
    node_key: null,
    formula: null,
    formula_deps: null,
    order_index: 0,
    is_required: false,
    default_value: null,
    created_at: '',
    updated_at: '',
  }
}

/** 表格助手测试宿主上下文。 */
interface Harness {
  ai: TableAi
  isFormOpen: ReturnType<typeof ref<boolean>>
  openCreate: ReturnType<typeof vi.fn>
  openEdit: ReturnType<typeof vi.fn>
  wrapper: ReturnType<typeof mount>
}

/**
 * 挂载使用表格助手逻辑的测试宿主。
 * @param columns 初始列定义列表
 */
function setup(columns: DatasetColumn[]): Harness {
  __resetSurfaces()
  let ai!: TableAi
  const isFormOpen = ref(false)
  const openCreate = vi.fn(() => {
    isFormOpen.value = true
  })
  const openEdit = vi.fn(() => {
    isFormOpen.value = true
  })
  const host = defineComponent({
    /** 初始化表格助手并返回空占位节点。 */
    setup() {
      ai = useTableAi({
        tableId: () => 't1',
        tableName: () => '光伏日报',
        columns: () => columns,
        isFormOpen,
        openCreate,
        openEdit,
      })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { ai, isFormOpen, openCreate, openEdit, wrapper }
}

/**
 * 触发一次公式提议客户端工具调用。
 * @param _ctx 测试宿主上下文
 * @param columnKey 目标列标识
 */
async function propose(_ctx: Harness, columnKey: string): Promise<void> {
  await runClientTool({
    call_id: 'c1',
    name: 'dataset.propose_formula',
    arguments: {
      column_key: columnKey,
      formula: '{本期} * 2',
      reading: '本期的两倍',
    },
  })
}

/** 验证公式提议的采纳、忽略与预填重置行为。 */
describe('采纳一条提议', () => {
  /** 验证针对已有列的提议在采纳时打开编辑弹窗并带入公式。 */
  it('已有的列走编辑弹窗', async () => {
    const ctx = setup([column('本期')])
    await propose(ctx, '本期')
    ctx.ai.adopt()
    expect(ctx.openEdit).toHaveBeenCalledTimes(1)
    expect(ctx.ai.seed.value.formula).toBe('{本期} * 2')
    ctx.wrapper.unmount()
  })

  /** 验证针对新列的提议在采纳时打开新增弹窗并携带公式与标识。 */
  it('没有的列走新增弹窗，并把标识一起带过去', async () => {
    const ctx = setup([column('本期')])
    await propose(ctx, '增量')
    ctx.ai.adopt()
    expect(ctx.openCreate).toHaveBeenCalledTimes(1)
    expect(ctx.ai.seed.value).toEqual({ formula: '{本期} * 2', key: '增量' })
    ctx.wrapper.unmount()
  })

  /** 验证采纳提议后当前提议卡片被清空。 */
  it('采纳之后那张卡就消失', async () => {
    const ctx = setup([column('本期')])
    await propose(ctx, '本期')
    ctx.ai.adopt()
    expect(ctx.ai.proposal.value).toBeNull()
    ctx.wrapper.unmount()
  })

  /** 验证表单弹窗关闭后预填数据被清空。 */
  it('弹窗关上之后预填清掉', async () => {
    const ctx = setup([column('本期')])
    await propose(ctx, '本期')
    ctx.ai.adopt()
    await ctx.wrapper.vm.$nextTick()
    ctx.isFormOpen.value = false
    await ctx.wrapper.vm.$nextTick()
    expect(ctx.ai.seed.value).toEqual({})
    ctx.wrapper.unmount()
  })

  /** 验证没有待处理提议时执行采纳不触发弹窗。 */
  it('没有提议在飞时采纳是空动作', () => {
    const ctx = setup([column('本期')])
    ctx.ai.adopt()
    expect(ctx.openCreate).not.toHaveBeenCalled()
    expect(ctx.openEdit).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })

  /** 验证忽略提议后清空卡片且不打开任何弹窗。 */
  it('不用：卡片消失且什么都不打开', async () => {
    const ctx = setup([column('本期')])
    await propose(ctx, '本期')
    ctx.ai.dismiss()
    expect(ctx.ai.proposal.value).toBeNull()
    expect(ctx.openEdit).not.toHaveBeenCalled()
    ctx.wrapper.unmount()
  })
})

/** 验证离开详情页时的清理行为。 */
describe('离开这一页', () => {
  /** 验证组件卸载时注销当前活动工作面。 */
  it('卸载时把工作面撤掉', () => {
    const ctx = setup([column('本期')])
    ctx.wrapper.unmount()
    expect(activeSurface()).toBeNull()
  })
})
