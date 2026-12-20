/**
 * @fileoverview 实时测试弹窗的自动推荐、异常反馈、缺数警示、条件微调与并发防护测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { AcModel, ModelRecommendResult } from '@dt/contracts'

import { BizError } from '@/api/client'
import * as hvac from '@/api/hvac'
import LiveTestDialog from '@/pages/Hvac/ModelDetail/components/LiveTestDialog.vue'
import { useAuthStore } from '@/stores/auth'
import { STAMP, liveReadings, liveUnit, model } from '@/testing/modelFixtures'

// 五项预测读数均为空的基准对象
const BLANK = {
  workshop_temp_avg: null,
  workshop_humidity_avg: null,
  fresh_air_temp: null,
  fresh_air_humidity: null,
  chilled_water_supply_temp: null,
}

/**
 * 构造模型推荐结果测试数据。
 * @param over 需要覆盖的推荐结果字段
 */
function recommendResult(
  over: Partial<ModelRecommendResult> = {},
): ModelRecommendResult {
  return {
    items: [
      {
        running_set: ['K11'],
        set_key: 'K11',
        p10: 6.1,
        p50: 12.4,
        p90: 24.8,
        interval_width_minutes: 18.7,
        instant_probability: 0.18,
        reliability: 'reliable',
        is_dedicated: true,
        is_recommended: true,
      },
    ],
    trained_at: STAMP,
    ...over,
  }
}

/**
 * 设置当前登录用户与权限列表。
 * @param codes 授予用户的权限编码列表
 */
function signIn(codes: string[]): void {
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
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn(['ac:view', 'ac:manage'])
  document.body.innerHTML = ''
  vi.spyOn(hvac, 'getRoomLiveReadings').mockResolvedValue(liveReadings())
  vi.spyOn(hvac, 'recommendWithAcModel').mockResolvedValue(recommendResult())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/**
 * 挂载实时测试弹窗并切换至打开状态。
 * @param over 需要覆盖的模型字段
 */
async function open(over: Partial<AcModel> = {}) {
  const wrapper = mount(LiveTestDialog, {
    props: { open: false, model: model(over) },
    attachTo: document.body,
  })
  await wrapper.setProps({ open: true })
  await flushPromises()
  return wrapper
}

/** 读取当前页面可见文本内容。 */
function bodyText(): string {
  return document.body.textContent ?? ''
}

/**
 * 点击包含指定文本的按钮并等待界面更新。
 * @param label 按钮包含的文本
 */
async function click(label: string): Promise<void> {
  const button = [...document.body.querySelectorAll('button')].find((node) =>
    node.textContent?.includes(label),
  )
  button?.click()
  await flushPromises()
}

/** 查询弹窗内全部数字输入框元素。 */
function numberFields(): HTMLInputElement[] {
  return [
    ...document.body.querySelectorAll<HTMLInputElement>(
      'input[role="spinbutton"]',
    ),
  ]
}

/**
 * 向指定序号的数字输入框写入值并触发更新。
 * @param at 输入框序号
 * @param value 目标输入文本
 */
async function typeNumber(at: number, value: string): Promise<void> {
  const field = numberFields()[at]
  if (field === undefined) throw new Error(`第 ${at} 个数字输入框不存在`)
  field.value = value
  field.dispatchEvent(new Event('input', { bubbles: true }))
  field.dispatchEvent(new Event('change', { bubbles: true }))
  await flushPromises()
}

/**
 * 切换手动微调开关状态。
 * @param on 目标开启状态
 */
async function toggleTuning(on: boolean): Promise<void> {
  const box = document.body.querySelector<HTMLInputElement>(
    'input[type="checkbox"]',
  )
  if (box === null) throw new Error('找不到微调开关')
  box.checked = on
  box.dispatchEvent(new Event('change', { bubbles: true }))
  await flushPromises()
}

/** 弹窗打开即加载并展示推荐结果相关测试。 */
describe('打开即出结果', () => {
  /** 验证全停时长仅在手动修改后标记为已手动调整。 */
  it.each([0, 30])(
    '自动读取到全停 %i 分钟时仅在手动修改后显示调整标记',
    async (idle) => {
      vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue({
        ...liveReadings(),
        idle_minutes: idle,
      })
      await open()
      expect(bodyText()).not.toContain('已手动调整')
      await typeNumber(0, '40')
      await click('按调整后条件重算')
      expect(bodyText()).toContain('已手动调整')
      await typeNumber(0, String(idle))
      await click('按调整后条件重算')
      expect(bodyText()).not.toContain('已手动调整')
    },
  )

  /** 验证打开弹窗时获取读数并发起推荐展示结果。 */
  it('取数与推荐各发一次，结果卡直接摆出来', async () => {
    await open()
    expect(hvac.getRoomLiveReadings).toHaveBeenCalledWith('r1')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledWith('m1', {
      at: '2026-08-12T03:00:00.000Z',
      readings: {
        K11: {
          sampled_at: '2026-08-12T02:59:00.000Z',
          workshop_temp_avg: 24.1,
          workshop_humidity_avg: 58,
          fresh_air_temp: 31.2,
          fresh_air_humidity: 71,
          chilled_water_supply_temp: 8.4,
        },
      },
    })
    expect(bodyText()).toContain('12.4 分钟')
    expect(bodyText()).toContain('推荐')
  })

  /** 验证界面展示逐台读数、回看范围与运行状态。 */
  it('逐台读数与取数时刻摆在下面供核对', async () => {
    await open()
    expect(bodyText()).toContain('回看 15 分钟')
    expect(bodyText()).toContain('24.1')
    expect(bodyText()).toContain('运行')
  })

  /** 验证未产出结果的组合展示在结果下方并说明原因。 */
  it('未出数的组合列在结果下方，说清为什么', async () => {
    await open()
    expect(bodyText()).toContain('有 1 个服务组合没有出数：K11+K12')
  })

  /** 验证点击重新取数并推荐会重新执行取数与推荐。 */
  it('footer 那颗重新取数并推荐会再走一遍两条请求', async () => {
    await open()
    await click('重新取数并推荐')
    expect(hvac.getRoomLiveReadings).toHaveBeenCalledTimes(2)
    expect(hvac.recommendWithAcModel).toHaveBeenCalledTimes(2)
  })
})

/** 实时读数获取异常相关测试。 */
describe('取数出问题', () => {
  /** 验证数据源不可用时提示不使用历史读数且不展示读数值。 */
  it('⚠ E1 数据源不可达：明说不拿旧数据顶上，且屏幕上不出现任何读数值', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockRejectedValue(
      new BizError(51601, '外部数据源不可用', 503, 't'),
    )
    await open()
    expect(bodyText()).toContain('不会使用历史读数替代实时数据')
    expect(bodyText()).not.toContain('24.1')
    expect(hvac.recommendWithAcModel).not.toHaveBeenCalled()
  })

  /** 验证数据源不可用时允许按未知条件试算并标明缺失信息。 */
  it('E1 下仍可按未知条件试算，且结果标明不含当前温湿度', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockRejectedValue(
      new BizError(51601, '外部数据源不可用', 503, 't'),
    )
    await open()
    await click('仍要按未知条件试算')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledWith('m1', {
      readings: {},
    })
    expect(bodyText()).toContain('不含当前温湿度')
  })

  /** 验证数据源不可用时支持手动录入现场读数并试算。 */
  it('工况源不可用时可手动录入，结果标明人工条件', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockRejectedValue(
      new BizError(51601, '不可用', 503, 't'),
    )
    vi.spyOn(hvac, 'listAcUnits').mockResolvedValue({
      page: 1,
      total: 1,
      size: 200,
      items: [
        {
          id: 'unit1',
          serial: 'K11',
          name: '空调一',
          room: { id: 'r1', name: '测试房' },
          workshop: { id: 'w', name: '车间' },
          created_at: STAMP,
          updated_at: STAMP,
        },
      ],
    })
    await open()
    await click('录入现场读数')
    await typeNumber(0, '30')
    await click('按录入条件试算')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledWith(
      'm1',
      expect.objectContaining({
        readings: { K11: { workshop_temp_avg: 30 } },
      }),
    )
    expect(bodyText()).toContain('已手动调整')
  })

  /** 验证房间未绑定空调时终止流程并提示。 */
  it('E2 房间没绑机组：终止，footer 只剩关闭', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(liveReadings([]))
    await open()
    expect(bodyText()).toContain('当前房间未绑定空调')
    expect(bodyText()).not.toContain('重新取数并推荐')
    expect(hvac.recommendWithAcModel).not.toHaveBeenCalled()
  })

  /** 验证其他取数错误时展示原因并支持重试。 */
  it('E3 其它错误：说原因并可重试', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockRejectedValue(new Error('boom'))
    await open()
    expect(bodyText()).toContain('请求失败')
    await click('重试')
    expect(hvac.getRoomLiveReadings).toHaveBeenCalledTimes(2)
  })
})

/** 读数缺失与陈旧提示相关测试。 */
describe('读数有问题', () => {
  /** 验证缺少房间温湿度时需用户确认后再试算。 */
  it('只有新风读数时需主动确认试算，和自动下发的工况门槛一致', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([liveUnit({ readings: { ...BLANK, fresh_air_temp: 31 } })]),
    )
    await open()
    expect(hvac.recommendWithAcModel).not.toHaveBeenCalled()
    await click('按现有读数试算')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledTimes(1)
    expect(bodyText()).toContain('缺少房间温湿度')
  })

  /** 验证五项预测读数全为空时等待用户主动试算。 */
  it('有采样时间但五项预测读数全部缺失时，等待用户主动试算', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([liveUnit({ readings: BLANK })]),
    )
    await open()
    expect(hvac.recommendWithAcModel).not.toHaveBeenCalled()
    expect(bodyText()).toContain('仍要按未知条件试算')
  })

  /** 验证时间窗内无任何读数时不自动推荐并允许手动试算。 */
  it('⚠ W1 窗内全无数据：不自动推荐，交给用户决定', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([
        liveUnit({ sampled_at: null, is_running: null, readings: BLANK }),
      ]),
    )
    await open()
    expect(bodyText()).toContain('分钟内无读数')
    expect(hvac.recommendWithAcModel).not.toHaveBeenCalled()
    await click('仍要按未知条件试算')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledWith('m1', {
      at: '2026-08-12T03:00:00.000Z',
      readings: {},
    })
  })

  /** 验证部分机组缺数时仍执行推荐并标记缺失机组。 */
  it('W2 部分缺数：照常推荐，缺的那台标「无数据」', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([
        liveUnit(),
        liveUnit({
          serial: 'K12',
          sampled_at: null,
          is_running: null,
          readings: BLANK,
        }),
      ]),
    )
    await open()
    expect(bodyText()).toContain('1 台机组窗内没有读数')
    expect(bodyText()).toContain('无数据')
    expect(hvac.recommendWithAcModel).toHaveBeenCalled()
    const call = vi.mocked(hvac.recommendWithAcModel).mock.calls[0]
    expect(Object.keys(call?.[1].readings ?? {})).toEqual(['K11'])
  })

  /** 验证读数陈旧时提示超龄机组数量与时长。 */
  it('⚠ W3 读数陈旧：说清几台多旧，采样列标警示色', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([liveUnit({ sampled_at: '2026-08-12T02:40:00.000Z' })]),
    )
    await open()
    expect(bodyText()).toContain('有 1 台的最新读数已经是 20 分钟前的了')
    expect(document.body.querySelector('.text-state-warning')).not.toBeNull()
  })

  /** 验证运行状态为空时展示为未知而非停机。 */
  it('⚠ is_running 为 null 渲染「未知」而不是「停机」', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([liveUnit({ is_running: null })]),
    )
    await open()
    expect(bodyText()).toContain('未知')
    expect(bodyText()).not.toContain('停机')
  })
})

/** 推荐请求异常相关测试。 */
describe('推荐出问题', () => {
  /** 验证模型未覆盖当前机组时提示重训并触发事件。 */
  it('⚠ E4 工件不认识这些机组：指路重训，并包权限门', async () => {
    vi.mocked(hvac.recommendWithAcModel).mockRejectedValue(
      new BizError(41620, '机组都不在训练时的清单里', 422, 't'),
    )
    const wrapper = await open()
    expect(bodyText()).toContain('当前模型版本未包含所选空调')
    await click('去重训')
    expect(wrapper.emitted('retrain')).toHaveLength(1)
  })

  /** 验证只读权限用户不显示去重训操作。 */
  it('E4 的「去重训」对只读账号不渲染', async () => {
    setActivePinia(createPinia())
    signIn(['ac:view'])
    vi.mocked(hvac.recommendWithAcModel).mockRejectedValue(
      new BizError(41620, '机组都不在训练时的清单里', 422, 't'),
    )
    await open()
    expect(bodyText()).toContain('当前模型版本未包含所选空调')
    expect(bodyText()).not.toContain('去重训')
  })

  /** 验证其他推荐错误时仅重试推荐不重复取数。 */
  it('E5 其它错误：只重试推荐，不重新取数', async () => {
    vi.mocked(hvac.recommendWithAcModel).mockRejectedValue(new Error('boom'))
    await open()
    expect(bodyText()).toContain('请求失败')
    await click('重试推荐')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledTimes(2)
    expect(hvac.getRoomLiveReadings).toHaveBeenCalledTimes(1)
  })
})

/** 模型训练状态提示相关测试。 */
describe('模型自身的状态', () => {
  /** 验证重训中状态提示当前使用上一次训练版本。 */
  it('M1 正在重训：说清用的是上一次的工件', async () => {
    await open({ status: 'training' })
    expect(bodyText()).toContain('这次用的是上一次训练的工件')
  })

  /** 验证重训失败状态提示使用更早的成功版本。 */
  it('M2 上次重训失败：说清用的是更早那一次', async () => {
    await open({ status: 'failed', error: '炸了' })
    expect(bodyText()).toContain('此前成功训练的模型版本')
  })
})

/** 工况条件微调与重新计算相关测试。 */
describe('微调与重算', () => {
  /** 验证清空过期机组读数且无有效输入时提示无实时读数。 */
  it('清空过期机组一个读数且没有有效输入时显示无读数提示', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([liveUnit({ sampled_at: '2026-08-12T02:50:00.000Z' })]),
    )
    await open()
    await toggleTuning(true)
    await typeNumber(0, '')
    await click('按调整后条件重算')
    expect(bodyText()).toContain('这次没有任何实时读数')
  })

  /** 验证过期机组重算时仅提交手动覆盖字段。 */
  it('过期机组只提交人工覆盖的字段', async () => {
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([liveUnit({ sampled_at: '2026-08-12T02:50:00.000Z' })]),
    )
    await open()
    await toggleTuning(true)
    await typeNumber(4, '9')
    await click('按调整后条件重算')
    const last = vi.mocked(hvac.recommendWithAcModel).mock.calls.at(-1)
    expect(last?.[1].readings?.['K11']).toEqual({
      chilled_water_supply_temp: 9,
    })
  })

  /** 验证微调默认收起且未修改条件时禁用重算按钮。 */
  it('微调默认收起；不改动时「按调整后条件重算」点不动', async () => {
    await open()
    expect(numberFields()).toHaveLength(1)
    const recompute = [...document.body.querySelectorAll('button')].find(
      (node) => node.textContent?.includes('按调整后条件重算'),
    )
    expect(recompute?.disabled).toBe(true)
  })

  /** 验证开启微调后五项读数均可编辑并提交重算。 */
  it('勾上微调后五项读数换成输入框，五项都能改', async () => {
    await open()
    await toggleTuning(true)
    expect(numberFields()).toHaveLength(6)
    await typeNumber(1, '61')
    await typeNumber(2, '33')
    await typeNumber(3, '70')
    await typeNumber(4, '9')
    await click('按调整后条件重算')
    expect(hvac.recommendWithAcModel).toHaveBeenLastCalledWith('m1', {
      at: '2026-08-12T03:00:00.000Z',
      readings: {
        K11: {
          workshop_temp_avg: 24.1,
          workshop_humidity_avg: 61,
          fresh_air_temp: 33,
          fresh_air_humidity: 70,
          chilled_water_supply_temp: 9,
        },
      },
    })
  })

  /** 验证清空某读数字段时提交请求省略该字段。 */
  it('⚠ 清空一格 = 缺测：那个字段整个不发，不发 null 也不填 0', async () => {
    await open()
    await toggleTuning(true)
    await typeNumber(0, '')
    await click('按调整后条件重算')
    const last = vi.mocked(hvac.recommendWithAcModel).mock.calls.at(-1)
    expect(last?.[1].readings?.['K11']).not.toHaveProperty('workshop_temp_avg')
    expect(last?.[1].readings?.['K11']).toHaveProperty('fresh_air_temp')
  })

  /** 验证修改读数后顶部与结果区均标识人工调整。 */
  it('⚠ 改过读数后两处都要标：顶部提示与结果区标签', async () => {
    await open()
    await toggleTuning(true)
    await typeNumber(0, '26.5')
    await click('按调整后条件重算')
    expect(hvac.recommendWithAcModel).toHaveBeenLastCalledWith('m1', {
      at: '2026-08-12T03:00:00.000Z',
      readings: {
        K11: {
          workshop_temp_avg: 26.5,
          workshop_humidity_avg: 58,
          fresh_air_temp: 31.2,
          fresh_air_humidity: 71,
          chilled_water_supply_temp: 8.4,
        },
      },
    })
    expect(bodyText()).toContain('已手动调整')
    expect(bodyText()).toContain('不是当前实时工况')
  })

  /** 验证取消勾选微调会丢弃改动并恢复实时值。 */
  it('取消勾选丢弃全部改动，恢复实时值', async () => {
    await open()
    await toggleTuning(true)
    await typeNumber(0, '26.5')
    await toggleTuning(false)
    expect(bodyText()).toContain('24.1')
    expect(bodyText()).not.toContain('26.5')
  })

  /** 验证恢复实时值后仍可再次触发重算。 */
  it('已按修改值重算后，恢复实时值可以再次重算', async () => {
    await open()
    await toggleTuning(true)
    await typeNumber(0, '26.5')
    await click('按调整后条件重算')
    await toggleTuning(false)
    await click('按调整后条件重算')
    expect(hvac.recommendWithAcModel).toHaveBeenCalledTimes(3)
    expect(
      vi.mocked(hvac.recommendWithAcModel).mock.lastCall?.[1].readings?.['K11']
        ?.workshop_temp_avg,
    ).toBe(24.1)
  })

  /** 验证修改全停时长后可重算并随请求提交。 */
  it('全停时长改过也能重算，且真的发出去', async () => {
    await open()
    await typeNumber(0, '40')
    await click('按调整后条件重算')
    expect(hvac.recommendWithAcModel).toHaveBeenLastCalledWith(
      'm1',
      expect.objectContaining({ idle_minutes: 40 }),
    )
  })
})

/** 相对时间刷新定时器清理相关测试。 */
describe('相对时间的定时器', () => {
  /** 验证关闭弹窗后清理定时刷新任务。 */
  it('⚠ 关弹窗要把 30 秒 tick 停掉，否则它会一直转', async () => {
    vi.useFakeTimers()
    const wrapper = mount(LiveTestDialog, {
      props: { open: false, model: model() },
      attachTo: document.body,
    })
    await wrapper.setProps({ open: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await wrapper.setProps({ open: false })
    await vi.advanceTimersByTimeAsync(3_000)
    expect(vi.getTimerCount()).toBe(0)
  })
})

/** 弹窗重复开关竞态防护相关测试。 */
describe('关掉再打开', () => {
  /** 验证上一次打开期间发起的推荐结果不会覆盖新打开状态。 */
  it('⚠ 上一次打开时还在算的推荐，回来了也不许写进这一次', async () => {
    /** 释放旧请求结果的占位回调。 */
    let releaseOld: (value: ModelRecommendResult) => void = () => undefined
    vi.mocked(hvac.recommendWithAcModel).mockReturnValueOnce(
      new Promise((done) => {
        releaseOld = done
      }),
    )
    const wrapper = await open()
    await wrapper.setProps({ open: false })
    vi.mocked(hvac.getRoomLiveReadings).mockResolvedValue(
      liveReadings([
        liveUnit({ sampled_at: null, is_running: null, readings: BLANK }),
      ]),
    )
    await wrapper.setProps({ open: true })
    await flushPromises()
    releaseOld(recommendResult())
    await flushPromises()
    expect(bodyText()).not.toContain('12.4')
  })
})
