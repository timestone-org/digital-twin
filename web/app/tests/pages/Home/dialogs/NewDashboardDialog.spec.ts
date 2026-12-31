/**
 * @fileoverview 新建大屏弹窗的不同创建方式、重名提示、模板加载与旧联动节点映射契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DtNumberInput, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import type { DashboardTemplateSummary, Page } from '@dt/contracts'

import * as templatesApi from '@/api/dashboardTemplates'
import type { DashboardSummary, ProjectSummary } from '@/api/dashboardWire'
import NewDashboardDialog from '@/pages/Home/components/NewDashboardDialog.vue'

/**
 * 构造测试用项目摘要数据。
 * @param id 项目标识
 * @param name 项目名称
 */
function project(id: string, name: string): ProjectSummary {
  return {
    id,
    name,
    description: null,
    themeJson: {},
    brandJson: {},
    dashboardCount: 1,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

/**
 * 构造测试用大屏摘要数据。
 * @param id 大屏标识
 * @param name 大屏名称
 */
function dashboard(id: string, name: string): DashboardSummary {
  return {
    id,
    projectId: 'p1',
    name,
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 1,
    schemaVersion: 1,
    isPublic: false,
    nodeCount: 3,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

/**
 * 构造测试用模板摘要数据。
 * @param id 模板标识
 * @param name 模板名称
 */
function template(id: string, name: string): DashboardTemplateSummary {
  return {
    id,
    name,
    description: null,
    category: '能源',
    thumbnail: null,
    sourceProjectId: null,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

/**
 * 构造测试用模板分页结果。
 * @param items 当前页模板列表
 */
function templatePage(
  items: DashboardTemplateSummary[],
): Page<DashboardTemplateSummary> {
  return { items, total: items.length, page: 1, size: 100 }
}

/**
 * 挂载新建大屏弹窗组件。
 * @param open 弹窗是否打开
 */
function mountDialog(open: boolean) {
  return mount(NewDashboardDialog, {
    props: {
      open,
      projects: [project('p1', 'A 园区'), project('p2', 'B 园区')],
      currentProjectId: 'p1',
      dashboardsByProject: {
        p1: [dashboard('d1', '总览'), dashboard('d2', '能耗')],
      },
      presetTemplate: null,
      loading: false,
    },
    global: { stubs: { Teleport: true } },
  })
}

/**
 * 点击文本包含指定关键字的按钮。
 * @param wrapper 组件挂载包装器
 * @param label 按钮文本关键字
 */
async function clickText(
  wrapper: ReturnType<typeof mountDialog>,
  label: string,
): Promise<void> {
  const hit = wrapper
    .findAll('button')
    .find((button) => button.text().includes(label))
  expect(hit, `没有文案含「${label}」的按钮`).toBeDefined()
  await hit?.trigger('click')
}

beforeEach(() => {
  vi.spyOn(templatesApi, 'getDashboardTemplate').mockImplementation((id) =>
    Promise.resolve({
      ...template(id, '光伏总览'),
      payload: {
        schemaVersion: 1,
        name: '光伏总览',
        description: null,
        designWidth: 1920,
        designHeight: 1080,
        themeJson: {},
        chromeJson: {},
        nodes: [],
      },
    }),
  )

  vi.spyOn(templatesApi, 'listDashboardTemplates').mockResolvedValue(
    templatePage([template('t1', '光伏总览')]),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 验证空白、驾驶舱、复制与模板创建方式的表单与载荷。 */
describe('三种起手方式', () => {
  /** 验证打开时默认选中空白画布与当前项目。 */
  it('打开时落在空白画布，并预选当前项目', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })

    expect(wrapper.text()).toContain('按指定设计尺寸创建空白大屏')
    expect(wrapper.text()).toContain('A 园区')
  })

  /** 验证空白画布提交时仅携带设计尺寸。 */
  it('空白画布提交时带上设计尺寸，不带来源与模板', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await wrapper.findAll('input')[0]?.setValue('新屏')

    await clickText(wrapper, '创建大屏')

    expect(wrapper.emitted('submit')).toEqual([
      [
        {
          startMode: 'blank',
          projectId: 'p1',
          name: '新屏',
          designWidth: 1920,
          designHeight: 1080,
        },
      ],
    ])
  })

  /** 验证选择三列驾驶舱时展示说明并提交标准尺寸。 */
  it('选择三列驾驶舱展示起步内容，提交标准设计尺寸', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '三列驾驶舱')
    expect(wrapper.text()).toContain('三个可拖入模块的容器')
    await wrapper.get('input[type=text]').setValue('车间总览')
    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      startMode: 'cockpit',
      name: '车间总览',
      designWidth: 1920,
      designHeight: 1080,
    })
  })

  /** 验证复制大屏提交时携带源大屏标识与绑定选项。 */
  it('复制大屏提交时带上源屏 id', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '复制大屏')
    await wrapper.findAll('input')[0]?.setValue('副本屏')

    await clickText(wrapper, '创建大屏')

    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      startMode: 'copy',
      sourceDashboardId: 'd1',
      includePointBindings: true,
    })
  })

  /** 验证复制大屏时可取消包含点位绑定。 */
  it('复制时可选择忽略点位绑定', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '复制大屏')
    await wrapper.get('input[type=text]').setValue('副本')
    await wrapper.get('input[type=checkbox]').setValue(false)
    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      includePointBindings: false,
    })
  })

  /** 验证复制大屏模式隐藏设计尺寸与宽高输入及自定义尺寸提示。 */
  it('复制大屏模式隐藏设计尺寸与宽高输入，切回空白画布后恢复展示', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    expect(wrapper.findAllComponents(DtNumberInput)).toHaveLength(2)
    expect(wrapper.text()).toContain('设计尺寸')
    expect(wrapper.text()).toContain('宽度（px）')
    expect(wrapper.text()).toContain('高度（px）')

    const widthInput = wrapper.findAllComponents(DtNumberInput)[0]
    widthInput?.vm.$emit('update:modelValue', 1600)
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('自定义尺寸为')

    await clickText(wrapper, '复制大屏')
    expect(wrapper.findAllComponents(DtNumberInput)).toHaveLength(0)
    expect(wrapper.text()).not.toContain('设计尺寸')
    expect(wrapper.text()).not.toContain('宽度（px）')
    expect(wrapper.text()).not.toContain('高度（px）')
    expect(wrapper.text()).not.toContain('自定义尺寸为')

    await clickText(wrapper, '空白画布')
    expect(wrapper.findAllComponents(DtNumberInput)).toHaveLength(2)
    expect(wrapper.text()).toContain('设计尺寸')
    expect(wrapper.text()).toContain('宽度（px）')
    expect(wrapper.text()).toContain('高度（px）')
  })

  /** 验证使用模板需先选中模板再提交。 */
  it('使用模板时挑一张模板才能提交，且提交带上模板 id', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '使用模板')
    await flushPromises()

    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')).toBeUndefined()

    await clickText(wrapper, '光伏总览')
    await flushPromises()
    await clickText(wrapper, '创建大屏')

    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      startMode: 'template',
      templateId: 't1',
      name: '光伏总览',
    })
  })

  /** 验证携带预选模板打开时直接切换到模板创建模式。 */
  it('带着预选模板打开时直接落在使用模板那一档', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({
      open: true,
      presetTemplate: { id: 't9', name: '预选模板' },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('使用所选模板的布局和设计尺寸')
  })
})

/** 验证同名大屏提示与无复制来源时的空态展示。 */
describe('同名屏与来源为空', () => {
  /** 验证目标项目存在同名大屏时提示但不阻止提交。 */
  it('目标项目下已有同名屏时给提示但不拦', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true })
    await wrapper.findAll('input')[0]?.setValue('总览')

    expect(wrapper.text()).toContain('已有同名大屏')

    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })

  /** 验证无可选复制来源时展示提示文案。 */
  it('一张可复制的屏都没有时说清楚，而不是给个空下拉', async () => {
    const wrapper = mountDialog(false)
    await wrapper.setProps({ open: true, dashboardsByProject: {} })
    await clickText(wrapper, '复制大屏')

    expect(wrapper.text()).toContain('暂无可复制的大屏')
  })
})

/** 验证弹窗取消与关闭事件。 */
describe('关闭', () => {
  /** 验证点击取消触发关闭事件。 */
  it('点取消抛 update:open(false)', async () => {
    const wrapper = mountDialog(true)

    await clickText(wrapper, '取消')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})

/** 验证模板旧联动引用校验、取消与并发加载处理。 */
describe('模板里的旧联动', () => {
  const old = '0195d258-1d43-7a6c-806c-092dddc12e1e'
  const payload = {
    schemaVersion: 1,
    name: '历史模板',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {
      interactions: [
        {
          id: '弹出说明',
          source: { nodeId: 'key' },
          action: { type: 'openModal', target: old },
        },
      ],
    },
    nodes: [
      {
        clientKey: 'key',
        parentClientKey: null,
        moduleType: 'text',
        configJson: { __label: '包内标题' },
        bindings: [],
        x: 0,
        y: 0,
        w: 100,
        h: 50,
        zIndex: 0,
        isVisible: true,
      },
    ],
  }
  /**
   * 构造包含旧联动配置的模板详情数据。
   * @param id 模板标识
   */
  const detail = (id: string) => ({ ...template(id, '历史模板'), payload })
  /** 验证预选模板包含旧联动时需完成节点映射才可提交。 */
  it('模板库入口必须先读取该模板并完成选择，取消不会提交', async () => {
    const get = vi
      .spyOn(templatesApi, 'getDashboardTemplate')
      .mockResolvedValue(detail('t9'))
    const wrapper = mountDialog(false)
    await wrapper.setProps({
      open: true,
      presetTemplate: { id: 't9', name: '历史模板' },
    })
    await flushPromises()
    expect(get).toHaveBeenCalledWith('t9', expect.any(AbortSignal))
    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.text()).toContain('弹出说明')
    const selector = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '对应的包内节点')
    selector?.vm.$emit('update:modelValue', 'key')
    await wrapper.vm.$nextTick()
    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      templateId: 't9',
      interactionNodeMap: { [old]: 'key' },
    })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    await clickText(wrapper, '取消')
    expect(wrapper.emitted('submit')).toHaveLength(1)
  })
  /** 验证切换模板取消旧请求并在失败重试后才允许提交。 */
  it('切换模板丢弃迟到的旧详情，失败只提供重试，重试后才允许确认', async () => {
    /** 释放挂起的首个模板详情请求。 */
    let release = () => {}
    const get = vi
      .spyOn(templatesApi, 'getDashboardTemplate')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = () => resolve(detail('t9'))
          }),
      )
      .mockRejectedValueOnce(new Error('详情暂不可用'))
      .mockResolvedValueOnce({
        ...detail('t1'),
        payload: { ...payload, chromeJson: {} },
      })
    const wrapper = mountDialog(false)
    await wrapper.setProps({
      open: true,
      presetTemplate: { id: 't9', name: '历史模板' },
    })
    await flushPromises()
    await clickText(wrapper, '光伏总览')
    await flushPromises()
    release()
    await flushPromises()
    expect(get.mock.calls[0]?.[1]?.aborted).toBe(true)
    expect(wrapper.text()).toContain('请求失败，请重试')
    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')).toBeUndefined()
    await clickText(wrapper, '重试')
    await flushPromises()
    await clickText(wrapper, '创建大屏')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      templateId: 't1',
    })
    expect(wrapper.emitted('submit')?.[0]?.[0]).not.toHaveProperty(
      'interactionNodeMap',
    )
  })
})

/** 验证关闭预选模板后重新打开空白模式不重复读取旧模板。 */
it('关闭预选模板后再开空白大屏不会读取上次的模板', async () => {
  const detail = vi.spyOn(templatesApi, 'getDashboardTemplate')
  const wrapper = mountDialog(false)
  await wrapper.setProps({
    open: true,
    presetTemplate: { id: 't9', name: '历史模板' },
  })
  await flushPromises()
  await wrapper.setProps({ open: false, presetTemplate: null })
  await wrapper.setProps({ open: true })
  await flushPromises()
  expect(wrapper.text()).toContain('按指定设计尺寸创建空白大屏')
  expect(detail).toHaveBeenCalledTimes(1)
})
