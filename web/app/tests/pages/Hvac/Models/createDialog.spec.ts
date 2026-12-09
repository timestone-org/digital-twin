/**
 * @fileoverview 新建模型对话框：覆盖度驱动的组合勾选、提交载荷、竞态防护。
 *
 * ⚠ 换房间会触发覆盖度取数：慢的那次后返回不许把勾选项刷成上一个房间的组合。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { Room, StartupBatches } from '@dt/contracts'

import { DtModal } from '@dt/ui'

import * as hvac from '@/api/hvac'
import CreateModelDialog from '@/pages/Hvac/Models/components/CreateModelDialog.vue'
import { STAMP, model } from '@/testing/modelFixtures'

function room(id: string, name: string): Room {
  return {
    id,
    name,
    workshop: { id: 'w1', name: '东车间' },
    ac_unit_count: 2,
    created_at: STAMP,
    updated_at: STAMP,
  }
}

function batches(over: Partial<StartupBatches> = {}): StartupBatches {
  return {
    items: [],
    current: {
      id: 'b1',
      status: 'ready',
      is_current: true,
      params_fingerprint: 'abc',
      logic_version: 2,
      window_start: STAMP,
      window_end: STAMP,
      shard_total: 1,
      shard_done: 1,
      episode_count: 10,
      unmatched_exclusion_count: 0,
      created_at: STAMP,
      updated_at: STAMP,
    },
    coverage: [
      { running_set: ['K12', 'K11'], usable_count: 110 },
      { running_set: ['K11'], usable_count: 12 },
    ],
    expected_fingerprint: 'abc',
    is_stale: false,
    source_range: null,
    ...over,
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  document.body.innerHTML = ''
  vi.spyOn(hvac, 'getStartupBatches').mockResolvedValue(batches())
  vi.spyOn(hvac, 'createAcModel').mockResolvedValue(model())
})

enableAutoUnmount(afterEach)

afterEach(() => {
  vi.restoreAllMocks()
})

async function open(mode: '仅开机' | '仅关机' | '开机和关机' = '仅开机') {
  const wrapper = mount(CreateModelDialog, {
    attachTo: document.body,
    props: { open: true, rooms: [room('r1', '注塑房'), room('r2', '仓库')] },
  })
  await flushPromises()
  findButton(mode)?.click()
  await flushPromises()
  return wrapper
}

/** 弹层 Teleport 到 body：查询一律走 document，wrapper 只拿事件。 */
function bodyText(): string {
  return document.body.textContent ?? ''
}

function findButton(label: string): HTMLButtonElement | undefined {
  return [...document.body.querySelectorAll('button')].find(
    (item) => item.textContent?.trim() === label,
  )
}

/** DtSelect 是自绘下拉：点开触发器再点选项。 */
async function pickRoom(label: string): Promise<void> {
  const trigger = document.body.querySelector<HTMLButtonElement>(
    'button[aria-haspopup="listbox"]',
  )
  trigger?.click()
  await flushPromises()
  const option = [...document.body.querySelectorAll('[role="option"]')].find(
    (item) => item.textContent?.includes(label),
  )
  ;(option as HTMLElement | undefined)?.click()
  await flushPromises()
}

describe('组合勾选', () => {
  it('选了房间才列组合，标着各自的可用事件数', async () => {
    await open()
    expect(bodyText()).toContain('先选房间')
    await pickRoom('注塑房')
    expect(bodyText()).toContain('K11+K12（可用 110 条）')
    expect(bodyText()).toContain('K11（可用 12 条）')
  })

  it('房间没抽取过时说清先去重算，而不是给一个空列表', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ current: null, coverage: [] }),
    )
    await open()
    await pickRoom('注塑房')
    expect(bodyText()).toContain('先去开机事件页重算')
  })

  it.each([
    ['仅开机', 'startup'],
    ['开机和关机', 'both'],
  ] as const)('%s 提交对应的用途、排序的组合与名称', async (label, mode) => {
    const wrapper = await open(label)
    await pickRoom('注塑房')
    const checkbox = document.body.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    checkbox?.click()
    await flushPromises()
    const name = [...document.body.querySelectorAll('input')].find(
      (item) => item.type === 'text',
    )
    if (name) {
      name.value = '  早班模型  '
      name.dispatchEvent(new Event('input'))
    }
    await flushPromises()
    findButton('建模并训练')?.click()
    await flushPromises()
    expect(hvac.createAcModel).toHaveBeenCalledWith({
      room_id: 'r1',
      name: '早班模型',
      prediction_mode: mode,
      serving_sets: [['K11', 'K12']],
      half_life_days: 180,
    })
    expect(wrapper.emitted('created')).toEqual([['m1']])
  })

  it('⚠ 换房间的竞态：慢的那次后返回不许把组合刷成上一个房间的', async () => {
    let releaseFirst: (value: StartupBatches) => void = () => undefined
    vi.mocked(hvac.getStartupBatches)
      .mockImplementationOnce(
        () =>
          new Promise<StartupBatches>((resolve) => {
            releaseFirst = resolve
          }),
      )
      .mockResolvedValueOnce(
        batches({
          coverage: [{ running_set: ['K21'], usable_count: 5 }],
        }),
      )
    await open()
    await pickRoom('注塑房')
    await pickRoom('仓库')
    // 第一个房间的响应这时才回来——必须被丢弃
    releaseFirst(batches())
    await flushPromises()
    expect(bodyText()).toContain('K21')
    expect(bodyText()).not.toContain('K11+K12')
  })
})

describe('对话框状态', () => {
  it('关了再开：上一次的房间、勾选与错误全部重置', async () => {
    const wrapper = await open()
    await pickRoom('注塑房')
    expect(bodyText()).toContain('K11+K12')
    await wrapper.setProps({ open: false })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(findButton('仅开机')?.getAttribute('aria-pressed')).toBe('false')
    expect(bodyText()).not.toContain('服务组合')
  })

  it('覆盖度取不回来时给出人话原因', async () => {
    vi.mocked(hvac.getStartupBatches).mockRejectedValue(new Error('boom'))
    await open()
    await pickRoom('注塑房')
    expect(bodyText()).toContain('请求失败')
  })

  it('取消勾选后提交钮回到禁用', async () => {
    await open()
    await pickRoom('注塑房')
    const checkbox = document.body.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    checkbox?.click()
    await flushPromises()
    checkbox?.click()
    await flushPromises()
    expect(findButton('建模并训练')?.disabled).toBe(true)
  })

  // 折叠开关只改一段文案：不给 aria-expanded 的话，读屏用户不知道下面还有一截
  it('「高级参数」开关带 aria-expanded，随开合翻转', async () => {
    await open()
    const toggle = findButton('高级参数…')
    expect(toggle?.getAttribute('aria-expanded')).toBe('false')

    toggle?.click()
    await flushPromises()

    expect(findButton('收起高级参数')?.getAttribute('aria-expanded')).toBe(
      'true',
    )
  })

  it('描述与高级参数一并进载荷', async () => {
    await open()
    await pickRoom('注塑房')
    document.body
      .querySelector<HTMLInputElement>('input[type="checkbox"]')
      ?.click()
    await flushPromises()
    const inputs = [...document.body.querySelectorAll('input')].filter(
      (item) => item.type === 'text',
    )
    const name = inputs[0]
    const description = inputs[1]
    if (name) {
      name.value = '带描述'
      name.dispatchEvent(new Event('input'))
    }
    if (description) {
      description.value = '  夜班用  '
      description.dispatchEvent(new Event('input'))
    }
    findButton('高级参数…')?.click()
    await flushPromises()
    findButton('建模并训练')?.click()
    await flushPromises()
    expect(hvac.createAcModel).toHaveBeenCalledWith(
      expect.objectContaining({ name: '带描述', description: '夜班用' }),
    )
  })

  it('提交失败把原因留在对话框里，不静默关掉', async () => {
    vi.mocked(hvac.createAcModel).mockRejectedValue(new Error('409'))
    const wrapper = await open()
    await pickRoom('注塑房')
    document.body
      .querySelector<HTMLInputElement>('input[type="checkbox"]')
      ?.click()
    await flushPromises()
    const name = [...document.body.querySelectorAll('input')].find(
      (item) => item.type === 'text',
    )
    if (name) {
      name.value = '会失败'
      name.dispatchEvent(new Event('input'))
    }
    await flushPromises()
    findButton('建模并训练')?.click()
    await flushPromises()
    expect(bodyText()).toContain('请求失败')
    expect(wrapper.emitted('created')).toBeUndefined()
  })
})

describe('覆盖度的几种落点', () => {
  function running(): StartupBatches {
    const base = batches()
    return batches({
      coverage: [],
      current:
        base.current === null ? null : { ...base.current, status: 'running' },
    })
  }

  it('⚠ 首次抽取还在跑、覆盖度为空时说清要等，不停在「正在取」', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(running())
    await open()
    await pickRoom('注塑房')
    expect(bodyText()).not.toContain('正在取组合覆盖度')
    expect(bodyText()).toContain('抽取还在进行')
  })

  it('⚠ 抽完了却一个可用组合都没有时说清去哪看', async () => {
    vi.mocked(hvac.getStartupBatches).mockResolvedValue(
      batches({ coverage: [] }),
    )
    await open()
    await pickRoom('注塑房')
    expect(bodyText()).not.toContain('正在取组合覆盖度')
    expect(bodyText()).toContain('还没有可用组合')
  })

  it('真在取的时候才说「正在取」', async () => {
    let release: (value: StartupBatches) => void = () => undefined
    vi.mocked(hvac.getStartupBatches).mockReturnValue(
      new Promise((done) => {
        release = done
      }),
    )
    await open()
    await pickRoom('注塑房')
    expect(bodyText()).toContain('正在取组合覆盖度')
    release(batches())
    await flushPromises()
    expect(bodyText()).not.toContain('正在取组合覆盖度')
  })
})

describe('误关保护', () => {
  it('选用途与组合也算填过，误点遮罩要拦下', async () => {
    const wrapper = mount(CreateModelDialog, {
      attachTo: document.body,
      props: { open: false, rooms: [room('r1', '注塑房')], roomId: 'r1' },
    })
    await wrapper.setProps({ open: true })
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(false)
    findButton('仅开机')?.click()
    await flushPromises()
    const box = document.body.querySelector<HTMLInputElement>(
      'input[type="checkbox"]',
    )
    box?.click()
    await flushPromises()
    expect(wrapper.getComponent(DtModal).props('dirty')).toBe(true)
  })
})

it('仅关机可从无开机批次的房间创建，返回模型详情', async () => {
  const wrapper = await open('仅关机')
  await pickRoom('注塑房')
  expect(hvac.getStartupBatches).not.toHaveBeenCalled()
  expect(bodyText()).not.toContain('服务组合')
  const name =
    document.body.querySelector<HTMLInputElement>('input[type="text"]')
  if (!name) throw new Error('缺少模型名称')
  name.value = '关机试算'
  name.dispatchEvent(new Event('input'))
  await flushPromises()
  findButton('创建模型')?.click()
  await flushPromises()
  expect(hvac.createAcModel).toHaveBeenCalledWith({
    prediction_mode: 'shutdown',
    room_id: 'r1',
    name: '关机试算',
  })
  expect(wrapper.emitted('created')).toEqual([['m1']])
})

it('切到仅关机时作废在途的开机覆盖请求，重新选择双用途再加载', async () => {
  let complete: (value: StartupBatches) => void = () => undefined
  vi.mocked(hvac.getStartupBatches).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        complete = resolve
      }),
  )
  await open()
  await pickRoom('注塑房')
  findButton('仅关机')?.click()
  await flushPromises()
  complete(batches())
  await flushPromises()
  expect(bodyText()).not.toContain('K11（可用')
  findButton('开机和关机')?.click()
  await flushPromises()
  expect(hvac.getStartupBatches).toHaveBeenCalledTimes(2)
  expect(bodyText()).toContain('K11（可用')
})
