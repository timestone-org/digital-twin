/**
 * @fileoverview 开关机事件、预测工作台、台账、原始数据与空间配置的弹窗守卫、防重锁及卸载清理测试。
 */
import { effectScope, reactive } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  AcCompliancePolicy,
  AcDataBinding,
  AcDataset,
  AcUnit,
  Page,
  Room,
  ShutdownEpisode,
  StartupBatches,
  StartupEpisode,
  Workshop,
} from '@dt/contracts'
import { DtButton, DtModal, DtSelect, useConfirm, useToast } from '@dt/ui'

import * as hvac from '@/api/hvac'
import * as modeling from '@/api/modeling'
import AcDataPage from '@/pages/Hvac/AcData/index.vue'
import UseVersionDialog from '@/pages/Hvac/PredictionStudio/components/UseVersionDialog.vue'
import SpaceNameDialog from '@/pages/Hvac/Spaces/components/SpaceNameDialog.vue'
import SpacesPage from '@/pages/Hvac/Spaces/index.vue'
import EpisodeCurveDialog from '@/pages/Hvac/Startups/components/EpisodeCurveDialog.vue'
import ExclusionDialog from '@/pages/Hvac/Startups/components/ExclusionDialog.vue'
import StartupFilters from '@/pages/Hvac/Startups/components/StartupFilters.vue'
import StartupsPage from '@/pages/Hvac/Startups/index.vue'
import AcDataDialog from '@/pages/Hvac/Units/components/AcDataDialog.vue'
import UnitsPage from '@/pages/Hvac/Units/index.vue'
import { useAcDataConfig } from '@/pages/Hvac/Units/scripts/useAcDataConfig'
import { useAuthStore } from '@/stores/auth'
import {
  dialogStubs,
  frozen,
  room as studioRoom,
  workflow,
} from '@/testing/hvacStudioFixtures'
import { STAMP, model } from '@/testing/modelFixtures'

const routeParams = reactive<Record<string, string>>({})
const routeQuery = reactive<Record<string, string | undefined>>({})

vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    path: '/hvac',
    params: routeParams,
    query: routeQuery,
  }),
  RouterLink: { template: '<a><slot /></a>' },
}))

/** 创建可手动控制的延迟 Promise。 */
function deferred<T>() {
  let resolve: ((value: T) => void) | undefined
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve: (value: T) => resolve?.(value) }
}

/** 构造具备空调查看与管理权限的测试登录态。 */
function signIn(): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: ['ac:view', 'ac:manage'],
    direct_permissions: [],
    permissions: ['ac:view', 'ac:manage'],
  }
  auth.accessToken = 'token'
}

/**
 * 构造分页列表响应夹具。
 * @param items 当前页数据项
 */
function page<TItem>(items: TItem[]): Page<TItem> {
  return { items, page: 1, size: 200, total: items.length }
}

/**
 * 构造车间测试夹具。
 * @param id 车间标识
 * @param name 车间名称
 * @param roomCount 房间数量
 */
function workshop(id = 'w1', name = '东车间', roomCount = 2): Workshop {
  return {
    id,
    name,
    room_count: roomCount,
    ac_unit_count: 1,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造房间测试夹具。
 * @param id 房间标识
 * @param name 房间名称
 * @param unitCount 空调数量
 */
function room(id = 'r1', name = '注塑房', unitCount = 2): Room {
  return {
    id,
    name,
    workshop: { id: 'w1', name: '东车间' },
    ac_unit_count: unitCount,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/**
 * 构造空调台账夹具。
 * @param id 空调标识
 * @param serial 空调序号
 */
function acUnit(id = 'a1', serial = 'K01'): AcUnit {
  return {
    id,
    serial,
    name: `空调 ${serial}`,
    room: { id: 'r1', name: '注塑房' },
    workshop: { id: 'w1', name: '东车间' },
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/** 构造原始分钟数据集夹具。 */
function dataset(): AcDataset {
  return {
    key: 'raw_minute',
    name: '原始数据',
    description: '逐分钟记录',
    metrics: [
      {
        key: 'workshop_temp_avg',
        name: '车间温度',
        unit: '℃',
        group: 'temperature',
        is_limitable: true,
        is_charted_by_default: true,
      },
    ],
  }
}

/** 构造默认空达标策略夹具。 */
function policy(): AcCompliancePolicy {
  return {
    non_winter: [],
    winter: [],
    winter_period: null,
    effective_season: 'non_winter',
    effective_at: STAMP,
    timezone: 'Asia/Shanghai',
  }
}

/**
 * 构造空调数据绑定夹具。
 * @param source 数据源对象名
 */
function binding(source = 'KTStartData_K01'): AcDataBinding {
  return {
    dataset: 'raw_minute',
    source_object: source,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

/** 构造开关机批次汇总夹具。 */
function batches(): StartupBatches {
  return {
    items: [],
    current: null,
    coverage: [{ running_set: ['K01'], usable_count: 10 }],
    expected_fingerprint: 'fp',
    is_stale: false,
    source_range: null,
  }
}

/** 构造单条开机事件夹具。 */
function startupEpisode(): StartupEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01'],
    complied_at: '2026-08-12T02:25:00.000Z',
    duration_minutes: 25,
    outcome: 'usable',
    readings: {},
    idle_minutes: 120,
    is_excluded: false,
    exclusion_reason: null,
  }
}

/** 构造单条关机事件夹具。 */
function shutdownEpisode(): ShutdownEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01'],
    lost_at: '2026-08-12T02:20:00.000Z',
    loss_minutes: 20,
    hold_minutes: 20,
    outcome: 'usable',
    readings: {},
    is_excluded: false,
    exclusion_reason: null,
  }
}

/**
 * 按文本或无障碍名称查找页面中的按钮并点击。
 * @param label 按钮文案或无障碍名称
 */
async function clickBodyButton(label: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find(
    (node) =>
      node.textContent?.trim() === label ||
      node.getAttribute('aria-label') === label,
  )
  if (!button) throw new Error(`找不到按钮 ${label}`)
  button.click()
  await flushPromises()
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn()
  for (const key of Object.keys(routeParams)) delete routeParams[key]
  for (const key of Object.keys(routeQuery)) delete routeQuery[key]
  localStorage.clear()
  document.body.innerHTML = ''
  useToast().clear()
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/** 开关机事件页与人工排除弹窗的守卫及生命周期测试。 */
describe('开关机事件弹窗与生命周期', () => {
  /** 验证排除弹窗在输入后开启脏守卫，并在提交中阻止关闭且禁用取消按钮。 */
  it('ExclusionDialog 透传脏状态与防关闭锁并禁用提交中取消按钮', async () => {
    const wrapper = mount(ExclusionDialog, {
      props: {
        modelValue: true,
        startedAt: '2026-08-12 10:00',
        busy: false,
        error: null,
      },
      global: { stubs: { teleport: true } },
    })
    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('dirty')).toBe(false)
    expect(modal.props('preventClose')).toBe(false)

    await wrapper.get('textarea').setValue('检修停机')
    await flushPromises()
    expect(modal.props('dirty')).toBe(true)

    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('.dt-modal__guard').exists()).toBe(true)

    await wrapper.setProps({ busy: true })
    expect(modal.props('preventClose')).toBe(true)
    const cancelBtn = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '取消')
    expect(cancelBtn?.props('disabled')).toBe(true)
    expect(
      wrapper.get('button[aria-label="关闭"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.get('.dt-modal').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()

    await wrapper.setProps({ busy: false })
    await wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '取消')
      ?.trigger('click')
    expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  })

  /** 验证打开排除弹窗清空上次错误，切房间或切页签关闭弹窗且卸载取消在途请求。 */
  it('重开排除弹窗清空上次错误，切房间或切 tab 关闭弹窗且卸载取消请求', async () => {
    const unitSignals: AbortSignal[] = []
    vi.spyOn(hvac, 'listWorkshops').mockResolvedValue(page([workshop()]))
    vi.spyOn(hvac, 'listRooms').mockResolvedValue(
      page([room('r1', '注塑房', 2), room('r2', '装配房', 2)]),
    )
    vi.spyOn(hvac, 'listAcUnits').mockImplementation((_query, signal) => {
      if (signal) unitSignals.push(signal)
      return Promise.resolve(page([acUnit()]))
    })
    vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([dataset()])
    vi.spyOn(hvac, 'getStartupBatches').mockResolvedValue(batches())
    vi.spyOn(hvac, 'getShutdownBatches').mockResolvedValue(batches())
    vi.spyOn(hvac, 'listStartupEpisodes').mockResolvedValue({
      items: [startupEpisode()],
      next: null,
      has_more: false,
    })
    vi.spyOn(hvac, 'listShutdownEpisodes').mockResolvedValue({
      items: [shutdownEpisode()],
      next: null,
      has_more: false,
    })
    vi.spyOn(hvac, 'listStartupPredictionBackfills').mockResolvedValue([])
    vi.spyOn(hvac, 'listShutdownPredictionBackfills').mockResolvedValue([])
    vi.spyOn(hvac, 'listRawSamples').mockResolvedValue({
      items: [],
      next: null,
      has_more: false,
    })
    vi.spyOn(hvac, 'putStartupExclusion').mockRejectedValueOnce(
      new Error('写库失败'),
    )

    const wrapper = mount(StartupsPage, {
      attachTo: document.body,
      global: {
        stubs: { DtLineChart: { template: '<div data-test="chart" />' } },
      },
    })
    await flushPromises()

    await clickBodyButton('排除')
    const box = document.querySelector<HTMLTextAreaElement>('textarea')
    if (box === null) throw new Error('缺少原因输入框')
    box.value = '检修'
    box.dispatchEvent(new Event('input', { bubbles: true }))
    await flushPromises()
    await clickBodyButton('确认排除')
    expect(wrapper.getComponent(ExclusionDialog).props('error')).toBeTruthy()

    await clickBodyButton('取消')
    await clickBodyButton('排除')
    expect(wrapper.getComponent(ExclusionDialog).props('error')).toBeNull()

    wrapper.getComponent(StartupFilters).vm.$emit('update:roomId', 'r2')
    await flushPromises()
    expect(wrapper.getComponent(ExclusionDialog).props('modelValue')).toBe(
      false,
    )

    await clickBodyButton('曲线')
    expect(wrapper.getComponent(EpisodeCurveDialog).props('modelValue')).toBe(
      true,
    )
    routeQuery.tab = 'shutdown'
    await flushPromises()
    expect(wrapper.getComponent(EpisodeCurveDialog).props('modelValue')).toBe(
      false,
    )

    const pendingUnits = deferred<Page<AcUnit>>()
    vi.mocked(hvac.listAcUnits).mockImplementationOnce((_query, signal) => {
      if (signal) unitSignals.push(signal)
      return pendingUnits.promise
    })
    wrapper.getComponent(StartupFilters).vm.$emit('update:roomId', 'r1')
    await flushPromises()
    const inFlightSignal = unitSignals.at(-1)
    expect(inFlightSignal?.aborted).toBe(false)
    wrapper.unmount()
    expect(inFlightSignal?.aborted).toBe(true)
    pendingUnits.resolve(page([acUnit()]))
    await flushPromises()
  })
})

/** 预测工作台版本绑定弹窗模式匹配与防关闭守卫测试。 */
describe('UseVersionDialog 模式过滤与提交保护', () => {
  /** 验证自动预选按当前工作流推导的预测模式过滤，且提交中阻止关闭弹窗。 */
  it('按工作流推导的 prediction_mode 过滤预选模型并在提交期阻止关闭', async () => {
    vi.spyOn(modeling, 'getModelingPipeline').mockResolvedValue({
      ...workflow,
      graph: frozen(false).graph,
    })
    const incompatible = model({
      id: 'm-startup',
      name: '仅开机模型',
      prediction_mode: 'startup',
      training_pipeline_id: workflow.id,
    })
    const compatible = model({
      id: 'm-shutdown',
      name: '仅关机模型',
      prediction_mode: 'shutdown',
      training_pipeline_id: workflow.id,
    })

    const mismatch = mount(UseVersionDialog, {
      props: {
        roomId: studioRoom.id,
        pipelineId: workflow.id,
        workflowName: workflow.name,
        models: [incompatible],
      },
      global: { stubs: dialogStubs },
    })
    await flushPromises()
    expect(mismatch.getComponent(DtSelect).props('modelValue')).toBe('')

    const pending = deferred<ReturnType<typeof model>>()
    vi.spyOn(hvac, 'retrainAcModel').mockReturnValue(pending.promise)
    const matched = mount(UseVersionDialog, {
      props: {
        roomId: studioRoom.id,
        pipelineId: workflow.id,
        workflowName: workflow.name,
        models: [incompatible, compatible],
      },
      global: { stubs: dialogStubs },
    })
    await flushPromises()
    expect(matched.getComponent(DtSelect).props('modelValue')).toBe(
      'm-shutdown',
    )

    const submitBtn = matched
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '绑定并训练')
    await submitBtn?.trigger('click')
    await flushPromises()
    expect(matched.getComponent(DtModal).props('preventClose')).toBe(true)
    await matched.get('.dt-modal__backdrop').trigger('click')
    expect(matched.emitted('close')).toBeUndefined()

    pending.resolve(compatible)
    await flushPromises()
    expect(matched.emitted('trainingStarted')).toEqual([['m-shutdown']])
  })
})

/** 空调台账数据弹窗守卫、删除防重锁与原始数据卸载清理测试。 */
describe('空调台账、数据弹窗与原始数据清理', () => {
  /** 验证数据与达标弹窗传递脏守卫与防关闭状态，保存后重置脏标志。 */
  it('AcDataDialog 编辑后触发脏守卫，忙碌期禁止关闭且保存后恢复干净', async () => {
    vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([dataset()])
    vi.spyOn(hvac, 'listAcDataBindings').mockResolvedValue([])
    vi.spyOn(hvac, 'getAcCompliancePolicy').mockResolvedValue(policy())
    vi.spyOn(hvac, 'listAcSourceObjects').mockResolvedValue([
      { name: 'KTStartData_K01', caption: '一号空调', row_count_hint: 100 },
    ])
    const pendingPut = deferred<AcDataBinding>()
    vi.spyOn(hvac, 'putAcDataBinding').mockReturnValue(pendingPut.promise)
    vi.spyOn(hvac, 'putAcCompliancePolicy').mockResolvedValue(policy())

    const wrapper = mount(AcDataDialog, {
      props: { modelValue: true, unit: acUnit() },
      global: { stubs: { teleport: true } },
    })
    await flushPromises()
    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('dirty')).toBe(false)
    expect(modal.props('preventClose')).toBe(false)

    wrapper
      .getComponent(DtSelect)
      .vm.$emit('update:modelValue', 'KTStartData_K01')
    await flushPromises()
    expect(modal.props('dirty')).toBe(true)

    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('.dt-modal__guard').exists()).toBe(true)

    const saveBindBtn = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '保存绑定')
    await saveBindBtn?.trigger('click')
    await flushPromises()
    expect(modal.props('preventClose')).toBe(true)
    expect(
      wrapper
        .findAllComponents(DtButton)
        .find((item) => item.text().trim() === '关闭')
        ?.props('disabled'),
    ).toBe(true)
    expect(
      wrapper.get('button[aria-label="关闭"]').attributes('disabled'),
    ).toBeDefined()

    pendingPut.resolve(binding('KTStartData_K01'))
    await flushPromises()
    expect(modal.props('dirty')).toBe(false)
    expect(modal.props('preventClose')).toBe(false)

    const limitField = wrapper.get<HTMLInputElement>(
      'input[aria-label^="非冬季车间温度上限"]',
    )
    await limitField.setValue('24')
    await flushPromises()
    expect(modal.props('dirty')).toBe(true)

    const saveLimitsBtn = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '保存达标范围')
    await saveLimitsBtn?.trigger('click')
    await flushPromises()
    expect(modal.props('dirty')).toBe(false)
  })

  /** 验证 useAcDataConfig 作用域销毁时取消在途加载并忽略迟到响应。 */
  it('useAcDataConfig 卸载取消 useRacedFetch，迟到响应不写入状态', async () => {
    const pendingBindings = deferred<AcDataBinding[]>()
    vi.spyOn(hvac, 'listAcDatasets').mockResolvedValue([dataset()])
    vi.spyOn(hvac, 'listAcDataBindings').mockReturnValue(
      pendingBindings.promise,
    )
    vi.spyOn(hvac, 'getAcCompliancePolicy').mockResolvedValue(policy())
    vi.spyOn(hvac, 'listAcSourceObjects').mockResolvedValue([])

    const scope = effectScope()
    onTestFinished(() => scope.stop())
    const config = scope.run(() => useAcDataConfig(() => 'a1'))
    if (!config) throw new Error('配置状态未初始化')
    const loading = config.load()
    scope.stop()
    pendingBindings.resolve([binding('KTStartData_K01')])
    await loading
    expect(config.sourceObject.value).toBe('')
    expect(config.boundObject.value).toBe('')
  })

  /** 验证台账页删除空调期间重复触发仅发起一次删除请求。 */
  it('Units removeUnit 在途期间防连击，仅调用一次删除接口', async () => {
    const pendingDelete = deferred<void>()
    vi.spyOn(hvac, 'listWorkshops').mockResolvedValue(page([workshop()]))
    vi.spyOn(hvac, 'listRooms').mockResolvedValue(page([room()]))
    vi.spyOn(hvac, 'listAcUnits').mockResolvedValue(page([acUnit()]))
    const deleteSpy = vi
      .spyOn(hvac, 'deleteAcUnit')
      .mockReturnValue(pendingDelete.promise)

    const wrapper = mount(UnitsPage, { attachTo: document.body })
    await flushPromises()
    const deleteButton = wrapper.get('[aria-label="删除空调"]')
    await deleteButton.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    await deleteButton.trigger('click')
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledTimes(1)

    pendingDelete.resolve()
    await flushPromises()
  })

  /** 验证原始数据页卸载时取消台账与目录的在途请求。 */
  it('AcData 卸载时取消目录与空调详情的 useRacedFetch', async () => {
    routeParams.acUnitId = 'a1'
    let capturedSignal: AbortSignal | undefined
    const pendingUnit = deferred<AcUnit>()
    const pendingCatalog = deferred<AcDataset[]>()
    vi.spyOn(hvac, 'getAcUnit').mockImplementation((_id, signal) => {
      capturedSignal = signal
      return pendingUnit.promise
    })
    vi.spyOn(hvac, 'listAcDatasets').mockReturnValue(pendingCatalog.promise)
    const samplesSpy = vi.spyOn(hvac, 'listRawSamples').mockResolvedValue({
      items: [],
      next: null,
      has_more: false,
    })
    vi.spyOn(hvac, 'getRawSeries').mockResolvedValue({
      interval_minutes: 5,
      metrics: [],
      points: [],
    })

    const wrapper = mount(AcDataPage, {
      attachTo: document.body,
      global: {
        stubs: { DtLineChart: { template: '<div data-test="chart" />' } },
      },
    })
    wrapper.unmount()
    expect(capturedSignal?.aborted).toBe(true)

    pendingUnit.resolve(acUnit())
    pendingCatalog.resolve([dataset()])
    await flushPromises()
    expect(samplesSpy).not.toHaveBeenCalled()
  })
})

/** 空间配置页删除防重锁与名称弹窗守卫测试。 */
describe('空间配置弹窗守卫与删除防重', () => {
  /** 验证空间名称弹窗修改后开启脏守卫，提交中阻止关闭并禁用取消按钮。 */
  it('SpaceNameDialog 透传脏状态与防关闭锁并禁用提交中取消按钮', async () => {
    const wrapper = mount(SpaceNameDialog, {
      props: {
        modelValue: true,
        title: '重命名车间',
        description: '',
        initial: '东车间',
        isBusy: false,
        error: null,
      },
      global: { stubs: { teleport: true } },
    })
    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('dirty')).toBe(false)
    expect(modal.props('preventClose')).toBe(false)

    await wrapper.get('input').setValue('西车间')
    await flushPromises()
    expect(modal.props('dirty')).toBe(true)
    await wrapper.get('.dt-modal__backdrop').trigger('click')
    await flushPromises()
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.find('.dt-modal__guard').exists()).toBe(true)

    await wrapper.setProps({ isBusy: true })
    expect(modal.props('preventClose')).toBe(true)
    const cancelBtn = wrapper
      .findAllComponents(DtButton)
      .find((item) => item.text().trim() === '取消')
    expect(cancelBtn?.props('disabled')).toBe(true)
    await wrapper.get('.dt-modal').trigger('keydown', { key: 'Escape' })
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  /** 验证删除车间与删除房间在途期间重复点击不会发起并发删除请求。 */
  it('Spaces removeWorkshop 与 removeRoom 在途时阻止重复删除', async () => {
    const pendingWorkshop = deferred<void>()
    const pendingRoom = deferred<void>()
    vi.spyOn(hvac, 'listWorkshops').mockResolvedValue(
      page([workshop('w1', '东车间', 1), workshop('w2', '西车间', 0)]),
    )
    const emptyRoom = room('r3', '备件房', 0)
    vi.spyOn(hvac, 'listRooms').mockResolvedValue(page([emptyRoom]))
    vi.spyOn(hvac, 'listAcUnits').mockResolvedValue(page([]))
    const deleteWorkshopSpy = vi
      .spyOn(hvac, 'deleteWorkshop')
      .mockReturnValue(pendingWorkshop.promise)
    const deleteRoomSpy = vi
      .spyOn(hvac, 'deleteRoom')
      .mockReturnValue(pendingRoom.promise)

    const wrapper = mount(SpacesPage, { attachTo: document.body })
    await flushPromises()

    const workshopBtn = wrapper.get('[aria-label="删除 西车间"]')
    const roomBtn = wrapper.get('[aria-label="删除房间 备件房"]')
    await workshopBtn.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    await workshopBtn.trigger('click')
    await roomBtn.trigger('click')
    await flushPromises()
    expect(deleteWorkshopSpy).toHaveBeenCalledTimes(1)
    expect(deleteRoomSpy).not.toHaveBeenCalled()

    pendingWorkshop.resolve()
    await flushPromises()

    const refreshedRoomBtn = wrapper.get('[aria-label="删除房间 备件房"]')
    await refreshedRoomBtn.trigger('click')
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    await refreshedRoomBtn.trigger('click')
    await flushPromises()
    expect(deleteRoomSpy).toHaveBeenCalledTimes(1)

    pendingRoom.resolve()
    await flushPromises()
  })
})
