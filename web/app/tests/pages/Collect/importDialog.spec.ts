/** @fileoverview 批量点位导入弹窗的预检、冲突识别、提交与模板导出交互测试。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { CollectPoint, CollectProtocol } from '@dt/contracts'
import { DtFilePicker, DtSwitch } from '@dt/ui'

import * as collectApi from '@/api/collect'
import * as downloadUtil from '@/utils/downloadJson'
import ImportPointsDialog from '@/pages/Collect/components/ImportPointsDialog.vue'
import { buildPointTemplateWorkbook } from '@/pages/Collect/scripts/pointWorkbook'

const HEADER = '点位编码,名称,寻址串' // 测试 CSV 默认表头

/**
 * 构造测试用采集点位夹具。
 * @param code 点位编码
 */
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

/**
 * 构造仅包含文本读取能力的 CSV 文件对象。
 * @param body CSV 文件文本内容
 */
function csvFile(body: string): File {
  return { name: 'points.csv', text: () => Promise.resolve(body) } as File
}

/**
 * 将点位列表包装为单页查询结果。
 * @param items 点位列表
 */
function listing(items: CollectPoint[]): {
  items: CollectPoint[]
  page: number
  size: number
  total: number
} {
  return { items, page: 1, size: 100, total: items.length }
}

/**
 * 挂载批量导入弹窗并触发打开态以完成初始加载。
 * @param existing 已有点位夹具列表
 * @param protocol 数据源协议
 */
async function render(
  existing: CollectPoint[] = [],
  protocol: CollectProtocol = 'opcua',
): Promise<VueWrapper> {
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue(listing(existing))
  const wrapper = mount(ImportPointsDialog, {
    props: { modelValue: false, source: { id: 's1', protocol } },
    attachTo: document.body,
  })
  await wrapper.setProps({ modelValue: true })
  await flushPromises()
  return wrapper
}

/**
 * 向导入弹窗提交指定内容的 CSV 文件并等待解析完成。
 * @param wrapper 组件挂载包装器
 * @param body CSV 文件文本内容
 */
async function select(wrapper: VueWrapper, body: string): Promise<void> {
  wrapper.findComponent(DtFilePicker).vm.$emit('select', [csvFile(body)])
  await flushPromises()
}

/**
 * 按文本前缀查找文档中的按钮元素。
 * @param prefix 按钮文本前缀
 */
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

/** 导入预检校验与编码扫描测试。 */
describe('预检', () => {
  /** 验证 Modbus 预检按完整地址和已有类型判定冲突并派生类型。 */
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

  /** 验证展示通过字段校验的行数。 */
  it('显示通过字段校验的行数', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1\nt2,压力,ns=2;s=P1`)

    expect(document.body.textContent).toContain('2 行通过字段校验')
  })

  /** 验证未通过校验的行单独统计并展示行号与原因。 */
  it('未通过字段校验的行单独计数，并列出行号与原因', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\n,缺编码,ns=2;s=T1\nt2,压力,ns=2;s=P1`)

    const text = document.body.textContent ?? ''
    expect(text).toContain('1 行未通过字段校验')
    expect(text).toContain('第 1 行')
    expect(text).toContain('点位编码不能为空')
  })

  /** 验证文件内重复编码会阻止导入并区分统计口径。 */
  it('文件内编码重复时区分字段校验与提交资格，并禁用导入按钮', async () => {
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1\nt1,温度二,ns=2;s=T2`)

    expect(document.body.textContent).not.toContain('可导入 2 行')
    expect(document.body.textContent).toContain('2 行通过字段校验')
    expect(document.body.textContent).toContain('文件内重复编码 1 个')
    expect(bodyButton('导入')?.disabled).toBe(true)
  })

  /** 验证缺少必填列时整表拒绝导入。 */
  it('缺必填列时整表拒绝', async () => {
    const wrapper = await render()
    await select(wrapper, '名称\n温度')

    expect(document.body.textContent).toContain('表头缺少必填列')
  })

  /** 验证已存编码默认更新且支持切换为跳过。 */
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

  /** 验证编码预检会遍历全部已有分页。 */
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

  /** 验证已有编码加载失败时明确提示并禁用提交。 */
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

  /** 验证切换数据源后过期查询结果不覆盖新源预检。 */
  it('切换数据源后，旧查询不能覆盖新源的编码匹配结果', async () => {
    /** 触发旧数据源点位查询完成的回调。 */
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

  /** 验证读取文件失败时提示错误并阻止提交旧文件。 */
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

  /** 验证同数据源引用刷新时保留已选文件与预检状态。 */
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

    await wrapper.setProps({ source: { id: 's1', protocol: 'opcua' } })
    await flushPromises()

    expect(list).toHaveBeenCalledTimes(1)
    expect(document.body.textContent).toContain('points.csv')
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(false)
  })

  /** 验证 HTTP 协议预检拒绝非法 JSON Pointer 并放行合法指针、根标量及仅更新非地址列。 */
  it('HTTP 协议预检校验 JSON Pointer 前导斜杠与转义规则并放行无地址更新', async () => {
    const wrapper = await render(
      [{ ...point('old'), address: '/data/old' }],
      'http',
    )
    await select(
      wrapper,
      [
        'code,name,address,deadband',
        'ok_ptr,温度,/data/temp,',
        'ok_root,根值,$,',
        'bad_slash,缺斜杠,data/temp,',
        'bad_esc,坏转义,/data/~2bad,',
        'old,,,0.5',
      ].join('\n'),
    )
    const text = document.body.textContent ?? ''
    expect(text).toContain('3 行通过字段校验')
    expect(text).toContain('2 行未通过字段校验')
    expect(text).toContain('JSON Pointer')
    expect(bodyButton('导入 3 个点位')?.disabled).toBe(false)
  })
})

/** 导入提交、错误处理与模板导出测试。 */
describe('提交', () => {
  /** 验证更新已有点位时忽略空白字段并触发刷新事件。 */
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

  /** 验证仅提供编码的已有点位可导入而新点位缺少必填项会报错。 */
  it('只有编码的已有点位可以导入，新点位缺少必填项单独报错', async () => {
    const wrapper = await render([point('t1')])
    await select(wrapper, '点位编码\nt1\nnew')
    expect(document.body.textContent).toContain('1 行通过字段校验')
    expect(document.body.textContent).toContain(
      '新增点位的名称、寻址串不能为空',
    )
    expect(bodyButton('导入 1 个点位')).toBeDefined()
  })

  /** 验证含井号的现场编码可通过预检并原样提交。 */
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

  /** 验证导入请求按批执行并在完成后通知外部刷新。 */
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

  /** 验证导入完成后禁用提交主按钮防止重复全量导入，重选文件后恢复可提交。 */
  it('导入完成后禁用提交主按钮以防重复提交，重选文件后恢复可用', async () => {
    const create = vi.spyOn(collectApi, 'importPoints').mockResolvedValue({
      created_count: 1,
      updated_count: 0,
      unchanged_count: 0,
      items: [point('t1')],
      address_checks: [],
    })
    const wrapper = await render()
    await select(wrapper, `${HEADER}\nt1,温度,ns=2;s=T1`)
    bodyButton('导入 1 个点位')?.click()
    await flushPromises()

    expect(create).toHaveBeenCalledTimes(1)
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(true)
    bodyButton('导入 1 个点位')?.click()
    await flushPromises()
    expect(create).toHaveBeenCalledTimes(1)

    await select(wrapper, `${HEADER}\nt2,压力,ns=2;s=P1`)
    expect(bodyButton('导入 1 个点位')?.disabled).toBe(false)
  })

  /** 验证未经现场确认的寻址串结果单独提示。 */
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

  /** 验证整批导入失败时展示批次号和受影响编码。 */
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

  /** 验证导入完成后同数据源引用刷新时保留结果摘要。 */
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

  /** 验证未提交文件保护、导入中禁用关闭及完成后可关闭。 */
  it('已选未提交文件时点击遮罩保留文件不关窗，导入进行中禁止关闭，完成后可正常关闭', async () => {
    /** 结束在途导入请求的回调。 */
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

  /** 验证支持导入新版 Excel 模板并拒绝旧版格式。 */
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

  /** 验证模板下载、现有点位导出与异常行 CSV 导出。 */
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
