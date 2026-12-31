/**
 * @fileoverview 导入大屏弹窗的新建、覆盖、点位绑定、联动节点映射与关闭行为契约测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { DtSelect } from '@dt/ui'
import type { DashboardExportPayload } from '@dt/contracts'

import ImportDashboardDialog from '@/pages/Home/components/ImportDashboardDialog.vue'

// 测试用大屏导出包数据
const PACKAGE: DashboardExportPayload = {
  schemaVersion: 1,
  name: '光伏总览',
  description: null,
  designWidth: 2560,
  designHeight: 1440,
  themeJson: {},
  chromeJson: {},
  nodes: [],
}

/**
 * 挂载导入大屏弹窗组件。
 * @param overrides 可覆盖的挂载配置项
 */
function mountDialog(
  overrides: {
    conflict?: boolean
    targets?: readonly { id: string; name: string }[]
    targetsLoading?: boolean
  } = {},
) {
  return mount(ImportDashboardDialog, {
    props: {
      open: false,
      payload: PACKAGE,
      projectName: 'A 园区',
      conflict: overrides.conflict ?? false,
      loading: false,
      targets: overrides.targets ?? [
        { id: 'd1', name: '总览' },
        { id: 'd2', name: '能耗' },
      ],
      targetsLoading: overrides.targetsLoading ?? false,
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

/** 验证导入包概览信息展示。 */
describe('包的概览', () => {
  /** 验证展示包名、设计尺寸、节点数与目标项目。 */
  it('把包名、设计尺寸、节点数与目标项目都摆出来', async () => {
    const wrapper = mountDialog()

    await wrapper.setProps({ open: true })

    expect(wrapper.text()).toContain('光伏总览')
    expect(wrapper.text()).toContain('2560 × 1440')
    expect(wrapper.text()).toContain('0 个节点')
    expect(wrapper.text()).toContain('A 园区')
  })
})

/** 验证新建大屏导入模式行为。 */
describe('新建大屏', () => {
  /** 验证无重名时默认使用导出包原名。 */
  it('没同名时用包里的原名', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    expect(
      wrapper.get<HTMLInputElement>('input[type=text]').element.value,
    ).toBe('光伏总览')
  })

  /** 验证存在重名时默认追加副本后缀并提示原因。 */
  it('有同名时自动加「副本」并说清为什么', async () => {
    const wrapper = mountDialog({ conflict: true })
    await wrapper.setProps({ open: true })

    expect(
      wrapper.get<HTMLInputElement>('input[type=text]').element.value,
    ).toBe('光伏总览 副本')
    expect(wrapper.text()).toContain('已有同名大屏')
  })

  /** 验证新建提交时携带去除空白的新名称且无目标屏。 */
  it('提交时抛新名字、目标屏为 null', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await wrapper.find('input[type=text]').setValue('  改个名  ')

    await clickText(wrapper, '导入')

    expect(wrapper.emitted('submit')).toEqual([
      [
        {
          newName: '改个名',
          targetDashboardId: null,
          includePointBindings: false,
        },
      ],
    ])
  })
})

/** 验证覆盖已有大屏导入模式行为。 */
describe('覆盖已有大屏', () => {
  /** 验证切换到覆盖模式时展示不可撤销提示。 */
  it('切到覆盖档时说清就地换配置且不可撤销', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    await clickText(wrapper, '覆盖已有大屏')

    expect(wrapper.text()).toContain('节点、绑定与主题将被覆盖')
    expect(wrapper.text()).toContain('不可撤销')
  })

  /** 验证覆盖提交时携带目标大屏标识且名称为空。 */
  it('提交时抛目标屏 id，新名字留空', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '覆盖已有大屏')

    await clickText(wrapper, '覆盖导入')

    expect(wrapper.emitted('submit')).toEqual([
      [{ newName: '', targetDashboardId: 'd1', includePointBindings: false }],
    ])
  })

  /** 验证无可覆盖大屏时显示提示且禁止提交。 */
  it('项目里一张屏都没有时提示改用新建，且提交不出去', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true, targets: [] })
    await clickText(wrapper, '覆盖已有大屏')

    expect(wrapper.text()).toContain('暂无可覆盖的大屏')

    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  /** 验证覆盖目标仍在加载中时不误报空列表并禁止提交。 */
  it('目标列表加载中时展示加载提示而非空态，且禁止覆盖提交', async () => {
    const wrapper = mountDialog({ targets: [], targetsLoading: true })
    await wrapper.setProps({ open: true })
    await clickText(wrapper, '覆盖已有大屏')

    expect(wrapper.text()).toContain('正在加载当前项目的大屏列表')
    expect(wrapper.text()).not.toContain('暂无可覆盖的大屏')

    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  /** 验证目标列表与重名状态异步到达后自动选中首个目标并追加副本后缀。 */
  it('目标与重名状态异步就绪后自动追加副本后缀并默认选中首个目标', async () => {
    const wrapper = mountDialog({ targets: [], targetsLoading: true })
    await wrapper.setProps({ open: true })
    expect(
      wrapper.get<HTMLInputElement>('input[type=text]').element.value,
    ).toBe('光伏总览')

    await wrapper.setProps({
      targets: [{ id: 'd9', name: '光伏总览' }],
      conflict: true,
      targetsLoading: false,
    })

    expect(
      wrapper.get<HTMLInputElement>('input[type=text]').element.value,
    ).toBe('光伏总览 副本')
    await clickText(wrapper, '覆盖已有大屏')
    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')).toEqual([
      [{ newName: '', targetDashboardId: 'd9', includePointBindings: false }],
    ])
  })

  /** 验证用户手动修改名称后异步到达的重名状态不覆盖用户输入。 */
  it('重名状态晚到时不覆盖用户已手动输入的大屏名称', async () => {
    const wrapper = mountDialog({ targets: [], targetsLoading: true })
    await wrapper.setProps({ open: true })
    await wrapper.get('input[type=text]').setValue('手工命名大屏')

    await wrapper.setProps({
      targets: [{ id: 'd9', name: '光伏总览' }],
      conflict: true,
      targetsLoading: false,
    })

    expect(
      wrapper.get<HTMLInputElement>('input[type=text]').element.value,
    ).toBe('手工命名大屏')
  })
})

/** 验证导入时点位绑定选项状态与重置。 */
describe('点位绑定', () => {
  /** 验证默认忽略绑定并在重新打开后恢复默认。 */
  it('默认忽略，勾选后保留，重新打开恢复默认', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })
    expect(
      wrapper.get<HTMLInputElement>('input[type=checkbox]').element.checked,
    ).toBe(false)
    await wrapper.get('input[type=checkbox]').setValue(true)
    await clickText(wrapper, '导入')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      includePointBindings: true,
    })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    expect(
      wrapper.get<HTMLInputElement>('input[type=checkbox]').element.checked,
    ).toBe(false)
  })
})

/** 验证弹窗取消与关闭事件。 */
describe('关闭', () => {
  /** 验证点击取消触发关闭事件。 */
  it('点取消抛 update:open(false)', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true })

    await clickText(wrapper, '取消')

    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})

/** 验证旧导出包联动节点引用映射与校验。 */
describe('旧包联动', () => {
  const legacy = '0195d258-1d43-7a6c-806c-092dddc12e1e'
  const linked: DashboardExportPayload = {
    ...PACKAGE,
    chromeJson: {
      interactions: [
        {
          id: '开关',
          source: { nodeId: legacy },
          action: { type: 'show', targets: [legacy] },
        },
        {
          id: '详情',
          source: { nodeId: 'label' },
          action: { type: 'openModal', target: legacy },
        },
      ],
    },
    nodes: [
      {
        clientKey: 'label',
        parentClientKey: null,
        moduleType: 'text',
        configJson: { __label: '运行状态' },
        bindings: [],
        x: 0,
        y: 0,
        w: 20,
        h: 20,
        zIndex: 0,
        isVisible: true,
      },
    ],
  }
  /** 验证未完成旧节点引用映射前禁止新建或覆盖提交。 */
  it('先列受影响规则，同一旧节点只选一次，确认前新建与覆盖都不能提交', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true, payload: linked })
    await clickText(wrapper, '导入')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.text()).toContain('开关')
    expect(wrapper.get('[role=combobox]').text()).toContain('选择包内节点')
    expect(wrapper.text()).toContain('详情')
    await clickText(wrapper, '覆盖已有大屏')
    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')).toBeUndefined()
    const select = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '对应的包内节点')
    expect(select).toBeDefined()
    select?.vm.$emit('update:modelValue', 'label')
    await wrapper.vm.$nextTick()
    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      interactionNodeMap: { [legacy]: 'label' },
      targetDashboardId: 'd1',
    })
  })
  /** 验证跨分页保留映射选择并在提交前校验全部引用。 */
  it('分页保留选择且覆盖前仍校验所有引用', async () => {
    const wrapper = mountDialog()
    const references = Array.from({ length: 17 }, (_, index) => `old-${index}`)
    const payload = {
      ...linked,
      chromeJson: {
        interactions: references.map((value) => ({
          source: { nodeId: 'label' },
          action: { type: 'show', targets: [value] },
        })),
      },
    }
    await wrapper.setProps({ open: true, payload })
    /** 返回当前页所有联动节点选择器组件。 */
    const selects = () =>
      wrapper
        .findAllComponents(DtSelect)
        .filter((item) => item.props('label') === '对应的包内节点')
    /** 将当前页所有联动节点选择器设为目标包内节点。 */
    function selectPage() {
      for (const item of selects()) item.vm.$emit('update:modelValue', 'label')
    }
    expect(selects()).toHaveLength(8)
    selectPage()
    await clickText(wrapper, '下一页')
    expect(selects()).toHaveLength(8)
    selectPage()
    await clickText(wrapper, '下一页')
    expect(selects()).toHaveLength(1)
    await clickText(wrapper, '覆盖已有大屏')
    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')).toBeUndefined()
    selectPage()
    await clickText(wrapper, '上一页')
    expect(
      selects().every((item) => item.props('modelValue') === 'label'),
    ).toBe(true)
    await clickText(wrapper, '覆盖导入')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toMatchObject({
      interactionNodeMap: Object.fromEntries(
        references.map((value) => [value, 'label']),
      ),
      targetDashboardId: 'd1',
    })
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    expect(
      wrapper.get('nav.dt-pagination[aria-label="联动节点分页"]').text(),
    ).toContain('第 1–8 条，共 17 条')
    expect(selects().every((item) => item.props('modelValue') === '')).toBe(
      true,
    )
  })

  /** 验证更换文件或关闭弹窗会清空先前的节点映射选择。 */
  it('更换文件与关闭会清掉同一旧引用的先前选择，取消不会提交', async () => {
    const wrapper = mountDialog()
    await wrapper.setProps({ open: true, payload: linked })
    const select = wrapper
      .findAllComponents(DtSelect)
      .find((item) => item.props('label') === '对应的包内节点')
    select?.vm.$emit('update:modelValue', 'label')
    await clickText(wrapper, '更换文件')
    expect(wrapper.emitted('choose-file')).toHaveLength(1)
    await wrapper.setProps({ payload: { ...linked, name: '另一份' } })
    await clickText(wrapper, '导入')
    expect(wrapper.emitted('submit')).toBeUndefined()
    await clickText(wrapper, '取消')
    expect(wrapper.emitted('update:open')).toEqual([[false]])
  })
})
