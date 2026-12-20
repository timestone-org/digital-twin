/**
 * @fileoverview 建表与改表弹窗的表单回填、字段校验、提交载荷、错误提示与保存事件契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { DatasetTable, DatasetTableSummary } from '@dt/contracts'
import { ERROR_CODES } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as dataset from '@/api/dataset'
import TableFormDialog from '@/pages/Dataset/Tables/components/TableFormDialog.vue'

const STAMP = '2026-01-01T00:00:00.000Z' // 测试用固定时间戳

/**
 * 构造测试用台账摘要对象。
 * @param over 需要覆盖的摘要字段
 */
function summary(over: Partial<DatasetTableSummary> = {}): DatasetTableSummary {
  return {
    id: 't1',
    code: 'energy_log',
    name: '能耗台账',
    description: '每小时一行',
    collect_mode: 'aggregate',
    collect_interval_ms: 3_600_000,
    retention_days: 90,
    last_collected_ts: null,
    is_enabled: true,
    column_count: 3,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

/** 构造测试用保存后的台账详情对象。 */
function created(): DatasetTable {
  return { ...summary({ id: 'new' }), columns: [] }
}

beforeEach(() => {
  vi.spyOn(dataset, 'createDatasetTable').mockResolvedValue(created())
  vi.spyOn(dataset, 'updateDatasetTable').mockResolvedValue(created())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

/**
 * 以打开态挂载台账表单弹窗。
 * @param table 待编辑的台账摘要，新建时传 null
 */
async function open(table: DatasetTableSummary | null) {
  const wrapper = mount(TableFormDialog, {
    props: { modelValue: true, table },
  })
  await flushPromises()
  return wrapper
}

/** 获取弹窗内全部输入元素。 */
function inputs(): HTMLInputElement[] {
  return [...document.querySelectorAll<HTMLInputElement>('.dt-input__el')]
}

/**
 * 向指定索引的输入框写入文本并派发输入事件。
 * @param index 输入框索引
 * @param value 目标输入文本
 */
async function type(index: number, value: string): Promise<void> {
  const field = inputs()[index]
  if (field === undefined) throw new Error(`第 ${index} 个输入框不存在`)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/**
 * 点击文本完全匹配的按钮。
 * @param text 目标按钮文本
 */
function clickByText(text: string): void {
  const button = [...document.querySelectorAll('button')].find(
    (node) => node.textContent?.trim() === text,
  )
  button?.click()
}

/** 点击保存按钮并等待异步提交完成。 */
async function save(): Promise<void> {
  clickByText('保存')
  await flushPromises()
}

/** 验证建表与改表弹窗的交互、校验与保存契约。 */
describe('建表 / 改表弹窗', () => {
  /** 验证新建模式下打开弹窗时名称与编码均为空。 */
  it('新建时是空表单', async () => {
    await open(null)
    expect(inputs()[0]?.value).toBe('')
    expect(inputs()[1]?.value).toBe('')
  })

  /** 验证编辑模式下打开弹窗即回填当前台账名称与编码。 */
  it('编辑时打开即铺好名称与编码', async () => {
    await open(summary())
    expect(inputs()[0]?.value).toBe('能耗台账')
    expect(inputs()[1]?.value).toBe('energy_log')
  })

  /** 验证编辑模式下编码输入框处于禁用状态并提示不可修改。 */
  it('⚠ 编辑时编码锁死：它是大屏绑定键的前半段，改一次全部绑定悬空', async () => {
    await open(summary())
    expect(inputs()[1]?.disabled).toBe(true)
    expect(document.body.textContent).toContain('创建后不可修改')
  })

  /** 验证新建模式下输入名称会自动生成编码建议。 */
  it('新建时编码可填，且跟着名称自动给一个建议', async () => {
    await open(null)
    await type(0, 'Energy Log')
    expect(inputs()[1]?.value).toBe('energy_log')
  })

  /** 验证手动修改编码后不再随名称变化被覆盖。 */
  it('⚠ 手打过编码之后就再也不被名称覆盖', async () => {
    await open(null)
    await type(1, 'my_code')
    await type(0, '换个名字')
    expect(inputs()[1]?.value).toBe('my_code')
  })

  /** 验证采集周期按秒录入并在提交时换算为毫秒。 */
  it('周期按秒填、按毫秒提交', async () => {
    await open(null)
    await type(0, '能耗')
    await type(1, 'energy')
    await save()
    expect(dataset.createDatasetTable).toHaveBeenCalledWith(
      expect.objectContaining({ collect_interval_ms: 60_000 }),
    )
  })

  /** 验证保留期留空时提交 null 表示永久保留。 */
  it('保留期留空即永久，提交的是 null 而不是 0', async () => {
    await open(null)
    await type(0, '能耗')
    await type(1, 'energy')
    await save()
    expect(dataset.createDatasetTable).toHaveBeenCalledWith(
      expect.objectContaining({ retention_days: null }),
    )
  })

  /** 验证保留期输入控件的最大值为 36500 天。 */
  it('保留期上限与后端同界：一百年，再长请留空', async () => {
    await open(null)
    const spin = document.body.querySelectorAll('[role="spinbutton"]')
    const retention = spin[spin.length - 1]
    expect(retention?.getAttribute('aria-valuemax')).toBe('36500')
  })

  /** 验证编辑保存不含编码字段且保存事件不返回新表标识。 */
  it('改表走 PATCH，且提交的补丁里没有 code', async () => {
    const wrapper = await open(summary())
    await save()
    expect(dataset.updateDatasetTable).toHaveBeenCalledWith(
      't1',
      expect.not.objectContaining({ code: expect.anything() }),
    )
    expect(wrapper.emitted('saved')?.[0]).toEqual(['台账已更新', null])
  })

  /** 验证新建保存成功后触发关闭并返回提示文案与新表标识。 */
  it('建表成功后报的是这张表的名字，并交出新表的 id 供调用方送人去配列', async () => {
    const wrapper = await open(null)
    await type(0, '能耗')
    await type(1, 'energy')
    await save()
    expect(wrapper.emitted('saved')?.[0]).toEqual([
      '台账「能耗台账」已创建',
      'new',
    ])
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })

  /** 验证名称为空时阻止提交并展示字段校验提示。 */
  it('名称没填时说清是哪一格错了，而不是点了没反应', async () => {
    await open(null)
    await save()
    expect(dataset.createDatasetTable).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请填台账名称')
  })

  /** 验证编码格式非法时阻止提交并提示编码规则。 */
  it('编码不合法时挡在提交前——后端的 pattern 就是这一条', async () => {
    await open(null)
    await type(0, '能耗')
    await type(1, '_bad code')
    await save()
    expect(dataset.createDatasetTable).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('以字母或数字开头')
  })

  /** 验证编码冲突错误就地展示且弹窗保持打开。 */
  it('⚠ 编码被占用是一句指向某一格的话，不弹成通用失败', async () => {
    vi.mocked(dataset.createDatasetTable).mockRejectedValue(
      new BizError(
        ERROR_CODES.datasetTableCodeTaken,
        '台账编码已被占用',
        409,
        'trace',
      ),
    )
    const wrapper = await open(null)
    await type(0, '能耗')
    await type(1, 'energy')
    await save()
    expect(document.body.textContent).toContain('台账编码已被占用')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证其他提交错误展示失败提示且弹窗保持打开。 */
  it('其余失败照旧给一句原因，且弹窗不关', async () => {
    vi.mocked(dataset.createDatasetTable).mockRejectedValue(new Error('boom'))
    const wrapper = await open(null)
    await type(0, '能耗')
    await type(1, 'energy')
    await save()
    expect(document.body.textContent).toContain('请求失败')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证点击取消按钮仅关闭弹窗且不发起创建请求。 */
  it('点取消只关窗，不发任何请求', async () => {
    const wrapper = await open(null)
    clickByText('取消')
    await flushPromises()
    expect(dataset.createDatasetTable).not.toHaveBeenCalled()
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })
})
