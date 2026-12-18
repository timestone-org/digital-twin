/**
 * @fileoverview 批量导入弹窗的预检与提交。
 *
 * ⚠ 三类问题必须分开讲，混成一句「导入失败」用户就只能一行行试：
 * 读不了的行（改文件）、文件内撞码（改文件）、库里已存（可以跳过）。
 * ⚠ 已有编码要**全量**扫：只比对当前页，第二页往后的冲突要到提交时才以 409
 * 冒出来，而那时整批已经被拒了。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { CollectPoint, CollectProtocol } from '@dt/contracts'
import { DtFilePicker, DtSwitch } from '@dt/ui'

import * as collectApi from '@/api/collect'
import * as downloadUtil from '@/utils/downloadJson'
import ImportPointsDialog from '@/pages/Collect/components/ImportPointsDialog.vue'
import { buildPointTemplateWorkbook } from '@/pages/Collect/scripts/pointWorkbook'

const HEADER = '点位编码,名称,寻址串'

function point(code: string): CollectPoint {
  return {
    id: code,
    source_id: 's1',
    node_key: `s1:${code}`,
    code,
    name: code,
    address: `ns=2;s=${code}`,
    data_type: 'float',
    unit: null,
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: true,
    archive_max_interval_ms: 60_000,
    archive_retention_days: null,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

/** 造一个只认 `text()` 的 File 假件：happy-dom 的 File 不带 text()。 */
function csvFile(body: string): File {
  return { name: 'points.csv', text: () => Promise.resolve(body) } as File
}

function listing(items: CollectPoint[]): {
  items: CollectPoint[]
  page: number
  size: number
  total: number
} {
  return { items, page: 1, size: 100, total: items.length }
}

async function render(
  existing: CollectPoint[] = [],
  protocol: CollectProtocol = 'opcua',
): Promise<VueWrapper> {
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue(listing(existing))
  const wrapper = mount(ImportPointsDialog, {
    props: { modelValue: false, source: { id: 's1', protocol } },
    attachTo: document.body,
  })
  // 弹窗在「打开」的那一刻才扫已有编码，故先合后开
  await wrapper.setProps({ modelValue: true })
  await flushPromises()
  return wrapper
}

/**
 * 选一份 CSV 进去。
 * ⚠ 按组件本体找而不是按名字找：名字是字符串，写错了 `findComponent` 会回一个
 * 空壳而不是报错，用例于是「什么都没选」却照样绿。
 */
async function select(wrapper: VueWrapper, body: string): Promise<void> {
  wrapper.findComponent(DtFilePicker).vm.$emit('select', [csvFile(body)])
  await flushPromises()
}

function bodyButton(prefix: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find((one) =>
    (one.textContent ?? '').trim().startsWith(prefix),
  )
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  document.body.innerHTML = ''
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('预检', () => {
  it('Modbus 预检按完整地址和已有类型识别冲突，新点留空类型可派生', async () => {
    const wrapper = await render(
      [{ ...point('old'), address: 'holding:0:uint16', data_type: 'int' }],
      'modbus_tcp',
    )
    await select(
      wrapper,
      'code,name,address,data_type\nnew,转速,holding:0:uint16,\nwrong,压力,input:1:float32,int\nold,,,float\nwide,宽值,holding:65534:float64,',
    )
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(document.body.textContent).toContain('3 行未通过字段校验')
    expect(document.body.textContent).toContain('越过地址上限')
    const imported = vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      items: [],
      address_checks: [],
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
    })
    bodyButton('导入 1 个点位')?.click()
    await flushPromises()
    expect(imported.mock.calls[0]?.[0].items).toEqual([
      {
        code: 'new',
        name: '转速',
        address: 'holding:0:uint16',
      },
    ])
  })

  it('显示通过字段校验的行数', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1\nt2,压力,ns=2;s=P1`)

    expect(document.body.textContent).toContain('2 行通过字段校验')
  })

  it('未通过字段校验的行单独计数，并列出行号与原因', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\n,缺编码,ns=2;s=T1\nt2,压力,ns=2;s=P1`)

    const text = document.body.textContent ?? ''
    expect(text).toContain('1 行未通过字段校验')
    expect(text).toContain('第 1 行')
    expect(text).toContain('点位编码不能为空')
  })

  it('文件内编码重复时区分字段校验与提交资格，并禁用导入按钮', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1\nt1,温度二,ns=2;s=T2`)

    expect(document.body.textContent).not.toContain('可导入 2 行')
    expect(document.body.textContent).toContain('2 行通过字段校验')
    expect(document.body.textContent).toContain('文件内重复编码 1 个')
    expect(bodyButton('导入')?.disabled).toBe(true)
  })

  it('缺必填列时整表拒绝', async () => {
    const wrapper = await render()
    await select(wrapper, '名称\n温度')

    expect(document.body.textContent).toContain('表头缺少必填列')
  })

  it('库里已存的编码默认更新，也可选择跳过', async () => {
    const wrapper = await render([point('t1')])
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1\nt2,压力,ns=2;s=P1`)

    const text = document.body.textContent ?? ''
    expect(text).toContain('已有点位编码 1 个')
    expect(bodyButton('导入 2 个点位')).toBeDefined()
    expect(text).toContain('空白字段保留原值')
    wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', true)
    await flushPromises()
    expect(bodyButton('导入 1 个点位')).toBeDefined()
  })

  it('已有编码是全量扫出来的，不只看第一页', async () => {
    const list = vi.spyOn(collectApi, 'listPoints')
    list.mockResolvedValueOnce({
      items: [point('t1')],
      page: 1,
      size: 100,
      total: 2,
    })
    list.mockResolvedValueOnce({
      items: [point('t2')],
      page: 2,
      size: 100,
      total: 2,
    })
    const wrapper = mount(ImportPointsDialog, {
      props: { modelValue: false, source: { id: 's1', protocol: 'opcua' } },
      attachTo: document.body,
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    await select(wrapper, `${HEADER}\nt2,压力,ns=2;s=P1`)

    expect(list).toHaveBeenCalledTimes(2)
    expect(document.body.textContent).toContain('已有点位编码 1 个')
  })

  it('已有编码取不到时如实说，不假装预检过了', async () => {
    vi.spyOn(collectApi, 'listPoints').mockRejectedValue(new Error('库挂了'))
    const wrapper = mount(ImportPointsDialog, {
      props: { modelValue: false, source: { id: 's1', protocol: 'opcua' } },
      attachTo: document.body,
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)

    expect(document.body.textContent).toContain('已有点位加载失败')
    expect(bodyButton('导入')?.disabled).toBe(true)
  })

  it('切换数据源后，旧查询不能覆盖新源的编码匹配结果', async () => {
    let finishOld: (value: ReturnType<typeof listing>) => void = () => undefined
    const pending = new Promise<ReturnType<typeof listing>>((resolve) => {
      finishOld = resolve
    })
    vi.spyOn(collectApi, 'listPoints')
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(listing([point('new_source_point')]))
    const wrapper = mount(ImportPointsDialog, {
      props: { modelValue: false, source: { id: 's1', protocol: 'opcua' } },
      attachTo: document.body,
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(bodyButton('导入')?.disabled).toBe(true)
    await wrapper.setProps({ source: { id: 's2', protocol: 'opcua' } })
    await flushPromises()
    await select(wrapper, '点位编码\nnew_source_point')
    finishOld(listing([point('old_source_point')]))
    await flushPromises()
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(false)
    expect(document.body.textContent).not.toContain('新增点位的名称')
  })

  it('读文件失败时显示原因且不能提交旧内容', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    wrapper.findComponent(DtFilePicker).vm.$emit('select', [
      {
        name: 'broken.csv',
        text: () => Promise.reject(new Error('文件读取失败')),
      },
    ])
    await flushPromises()
    expect(document.body.textContent).toContain('文件读取失败')
    expect(bodyButton('导入')?.disabled).toBe(true)
  })

  it('同一数据源对象引用刷新时不清空已选文件与预检结果，也不重复扫描已有点位', async () => {
    const list = vi
      .spyOn(collectApi, 'listPoints')
      .mockResolvedValue(listing([]))
    const wrapper = mount(ImportPointsDialog, {
      props: { modelValue: false, source: { id: 's1', protocol: 'opcua' } },
      attachTo: document.body,
    })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(list).toHaveBeenCalledTimes(1)

    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    expect(document.body.textContent).toContain('points.csv')
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(false)

    // 模拟采集页每 10 秒轮询返回同一数据源的新对象引用
    await wrapper.setProps({ source: { id: 's1', protocol: 'opcua' } })
    await flushPromises()

    expect(list).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('points.csv')
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(false)
  })
})

describe('提交', () => {
  it('只更新已有点位也会刷新，空白字段不进入请求', async () => {
    const imported = vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      items: [point('t1')],
      address_checks: [],
      created_count: 0,
      updated_count: 1,
      unchanged_count: 0,
    })
    const wrapper = await render([point('t1')])
    await select(
      wrapper,
      '点位编码,名称,寻址串,死区,归档,单位\nt1, ,ns=3;s=T1,0,否, ',
    )
    bodyButton('导入')?.click()
    await flushPromises()
    expect(imported).toHaveBeenCalledWith(
      {
        source_id: 's1',
        is_skipping_existing: false,
        items: [
          {
            code: 't1',
            address: 'ns=3;s=T1',
            deadband: 0,
            archive_enabled: false,
          },
        ],
      },
      expect.any(String),
    )
    expect(wrapper.emitted('imported')).toHaveLength(1)
    expect(document.body.textContent).toContain('更新 1 个')
  })

  it('只有编码的已有点位可以导入，新点位缺少必填项单独报错', async () => {
    const wrapper = await render([point('t1')])
    await select(wrapper, '点位编码\nt1\nnew')
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(document.body.textContent).toContain(
      '新增点位的名称、寻址串不能为空',
    )
    expect(bodyButton('导入 1 个点位')).toBeDefined()
  })

  it('包含 # 的现场点位预检通过，导入时保留编码和寻址串', async () => {
    const code = 'RS_HYGS_DLZX_1#PRESSUREPUMP_FREQ'
    const createdPoint = point(code)
    const create = vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      items: [createdPoint],
      address_checks: [
        { address: createdPoint.address, status: 'passed', detail: null },
      ],
    })
    const wrapper = await render()
    await select(
      wrapper,
      `${HEADER}\n${code},压力泵频率,${createdPoint.address}`,
    )
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(document.body.textContent).not.toContain('只能用字母')
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(false)
    bodyButton('导入')?.click()
    await flushPromises()
    expect(create).toHaveBeenCalledWith(
      {
        source_id: 's1',
        is_skipping_existing: false,
        items: [
          expect.objectContaining({ code, address: createdPoint.address }),
        ],
      },
      expect.any(String),
    )
    expect(wrapper.emitted('imported')).toHaveLength(1)
  })

  it('按批调后端，并在完成后通知外面刷新', async () => {
    const create = vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      items: [point('t1')],
      address_checks: [
        { address: 'ns=2;s=T1', status: 'passed', detail: null },
      ],
    })
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    bodyButton('导入')?.click()
    await flushPromises()

    expect(create).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('imported')).toHaveLength(1)
    expect(document.body.textContent).toContain('已新增 1 个点位')
  })

  it('⚠ 没到现场确认过的寻址串要说出来，不混进「成功」里', async () => {
    vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      items: [point('t1')],
      address_checks: [
        { address: 'ns=2;s=T1', status: 'unverified', detail: '采集侧离线' },
      ],
    })
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    bodyButton('导入')?.click()
    await flushPromises()

    expect(document.body.textContent).toContain('未能完成现场验证')
  })

  it('⚠ 整批被拒时列出这一批的编码，用户才回得去文件里找', async () => {
    vi.spyOn(collectApi, 'importPoints').mockRejectedValue(
      new Error('编码已存在'),
    )
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    bodyButton('导入')?.click()
    await flushPromises()

    const text = document.body.textContent ?? ''
    expect(text).toContain('第 1 批')
    expect(text).toContain('t1')
    expect(wrapper.emitted('imported')).toBeUndefined()
  })

  it('导入完成后同一数据源对象引用刷新时保留提交结果', async () => {
    vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      items: [point('t1')],
      address_checks: [],
    })
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    bodyButton('导入')?.click()
    await flushPromises()
    expect(document.body.textContent).toContain('已新增 1 个点位')

    await wrapper.setProps({ source: { id: 's1', protocol: 'opcua' } })
    await flushPromises()

    expect(document.body.textContent).toContain('points.csv')
    expect(document.body.textContent).toContain('已新增 1 个点位')
  })

  it('已选未提交文件时点击遮罩保留文件不关窗，导入进行中禁止关闭，完成后可正常关闭', async () => {
    let finishImport: (value: {
      created_count: number
      updated_count: number
      unchanged_count: number
      items: CollectPoint[]
      address_checks: []
    }) => void = () => undefined
    const pendingImport = new Promise<{
      created_count: number
      updated_count: number
      unchanged_count: number
      items: CollectPoint[]
      address_checks: []
    }>((resolve) => {
      finishImport = resolve
    })
    vi.spyOn(collectApi, 'importPoints').mockReturnValue(pendingImport)

    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)

    const backdrop = document.body.querySelector<HTMLElement>(
      '.dt-modal__backdrop',
    )
    backdrop?.click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(document.body.textContent).toContain('存在未提交的更改')
    expect(document.body.textContent).toContain('points.csv')

    bodyButton('导入 1 个点位')?.click()
    await flushPromises()

    backdrop?.click()
    document.body
      .querySelector('.dt-modal')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    document.body
      .querySelector('.dt-modal')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    document.body
      .querySelector<HTMLButtonElement>('[aria-label="关闭"]')
      ?.click()
    expect(bodyButton('取消')?.disabled).toBe(true)
    bodyButton('取消')?.click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    finishImport({
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      items: [point('t1')],
      address_checks: [],
    })
    await flushPromises()

    bodyButton('关闭')?.click()
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  it('支持直接上传 Excel（.xlsx）模板文件、筛选预览明细并拒绝旧版 .xls', async () => {
    const bytes = await buildPointTemplateWorkbook('s7')
    const copy = new Uint8Array(bytes.byteLength)
    copy.set(bytes)
    const xlsxFile = {
      name: 's7_points.xlsx',
      arrayBuffer: () => Promise.resolve(copy.buffer),
    } as File

    const wrapper = await render([point('oven_temp')], 's7')
    expect(document.body.textContent).toContain('下载 Excel 模板 (.xlsx)')
    expect(document.body.textContent).toContain('导出当前 1 个点位 (.xlsx)')

    wrapper.findComponent(DtFilePicker).vm.$emit('select', [xlsxFile])
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('6 行通过字段校验')
    })

    expect(document.body.textContent).toContain('已有点位编码 1 个')
    expect(document.body.textContent).toContain('DB10:0:float32')
    expect(document.body.textContent).toContain('DB10:12:string[20]')

    bodyButton('更新')?.click()
    await flushPromises()
    expect(document.body.textContent).toContain('oven_temp')

    bodyButton('清空文件')?.click()
    await flushPromises()
    expect(document.body.textContent).not.toContain('s7_points.xlsx')

    const oldXls = {
      name: 'legacy.xls',
      text: () => Promise.resolve(''),
    } as File
    wrapper.findComponent(DtFilePicker).vm.$emit('select', [oldXls])
    await flushPromises()
    expect(document.body.textContent).toContain('暂不支持旧版 .xls')
  })

  it('模板下载、现有点位导出与异常行 CSV 导出均可触发真实文件下载', async () => {
    const csvSpy = vi
      .spyOn(downloadUtil, 'downloadCsv')
      .mockImplementation(() => undefined)
    const bytesSpy = vi
      .spyOn(downloadUtil, 'downloadBytes')
      .mockImplementation(() => undefined)

    const wrapper = await render([point('oven_temp')], 's7')
    bodyButton('下载 Excel 模板 (.xlsx)')?.click()
    await vi.waitFor(() => expect(bytesSpy).toHaveBeenCalledTimes(1))
    expect(bytesSpy.mock.calls[0]?.[1]).toBe('西门子S7-点位导入模板.xlsx')

    bodyButton('下载 CSV 模板 (.csv)')?.click()
    expect(csvSpy).toHaveBeenCalledTimes(1)

    bodyButton('导出当前 1 个点位 (.xlsx)')?.click()
    await vi.waitFor(() => expect(bytesSpy).toHaveBeenCalledTimes(2))
    expect(bytesSpy.mock.calls[1]?.[1]).toContain('.xlsx')

    await select(
      wrapper,
      `${HEADER}\n,缺编码,DB10:0:float32\nt2,压力,DB10.DBD4`,
    )
    bodyButton('异常/重复')?.click()
    await flushPromises()
    bodyButton('导出异常行 CSV')?.click()
    expect(csvSpy).toHaveBeenCalledTimes(2)
    expect(csvSpy.mock.calls[1]?.[1]).toBe('点位导入异常行')
  })
})
