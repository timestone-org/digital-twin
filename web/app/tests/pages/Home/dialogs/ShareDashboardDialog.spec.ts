/**
 * @fileoverview 分享弹窗的发布、重新发布确认、撤回、并发竞态防护与链接复制契约测试。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { DtToastHost, useConfirm } from '@dt/ui'
import * as shareApi from '@/api/dashboardShare'
import type { DashboardPublicationState } from '@/api/dashboardShareWire'
import * as clipboard from '@/utils/clipboard'
import type { DashboardSummary } from '@/api/dashboardWire'
import ShareDashboardDialog from '@/pages/Home/components/ShareDashboardDialog.vue'

/**
 * 构造测试用大屏摘要数据。
 * @param isPublic 是否处于已公开状态
 */
function summary(isPublic: boolean): DashboardSummary {
  return {
    id: 'd1',
    projectId: 'p1',
    name: '光伏总览',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 1,
    schemaVersion: 1,
    isPublic,
    nodeCount: 4,
    createdAt: '2026-08-01T00:00:00Z',
    updatedAt: '2026-08-01T00:00:00Z',
  }
}

/**
 * 挂载分享大屏弹窗组件。
 * @param isPublic 大屏初始是否已公开
 */
function mountDialog(isPublic: boolean) {
  return mount(ShareDashboardDialog, {
    props: { open: true, dashboard: summary(isPublic) },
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
  vi.stubEnv('BASE_URL', '/ai/')
  vi.spyOn(shareApi, 'getDashboardPublication').mockResolvedValue({
    dashboardId: 'd1',
    isPublic: false,
    publicToken: null,
    unpublishedTargets: [],
  })
  vi.spyOn(shareApi, 'publishDashboard').mockResolvedValue({
    dashboardId: 'd1',
    isPublic: true,
    publicToken: 'tok-new',
  })
  vi.spyOn(shareApi, 'unpublishDashboard').mockResolvedValue({
    dashboardId: 'd1',
    isPublic: false,
    publicToken: null,
  })
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  useConfirm().resolve(false)
})

/** 验证未公开大屏的发布提示、关联检查与首次发布流程。 */
describe('未公开', () => {
  /** 验证展示未发布的跳转目标而不自动触发发布。 */
  it('只读取发布态，为尚未发布的跳转目标列出项目和大屏', async () => {
    vi.spyOn(shareApi, 'getDashboardPublication').mockResolvedValue({
      dashboardId: 'd1',
      isPublic: false,
      publicToken: null,
      unpublishedTargets: [
        { dashboardId: 't1', name: '测温总览', projectName: '车间 A' },
        { dashboardId: 't2', name: '设备明细', projectName: '车间 B' },
      ],
    })
    const wrapper = mountDialog(false)
    await flushPromises()

    expect(shareApi.getDashboardPublication).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('跳转目标尚未发布')
    expect(wrapper.text()).toContain('车间 A / 测温总览')
    expect(wrapper.text()).toContain('车间 B / 设备明细')
    expect(shareApi.publishDashboard).not.toHaveBeenCalled()
    expect(wrapper.find('input').exists()).toBe(false)
  })

  /** 验证未公开状态下展示免登录查看与可撤回提示。 */
  it('说清发布后是匿名可读，并且随时能撤回', () => {
    const wrapper = mountDialog(false)

    expect(wrapper.text()).toContain('当前大屏尚未公开')
    expect(wrapper.text()).toContain('持有链接的人可免登录查看')
  })

  /** 验证首次发布无需二次确认并输出公开链接与更新事件。 */
  it('首次发布不拦二次确认，成功后把链接摆出来并 emit updated', async () => {
    const wrapper = mountDialog(false)

    await clickText(wrapper, '发布并生成链接')
    await flushPromises()

    expect(shareApi.publishDashboard).toHaveBeenCalledWith('d1')
    expect(wrapper.emitted('updated')).toEqual([
      [{ dashboardId: 'd1', isPublic: true, publicToken: 'tok-new' }],
    ])
    expect(wrapper.find('input').element.value).toBe(
      `${location.origin}/ai/public/tok-new`,
    )
  })

  /** 验证发布失败时维持未公开状态且不触发更新事件。 */
  it('发布失败时不切成已公开态', async () => {
    vi.spyOn(shareApi, 'publishDashboard').mockRejectedValue(new Error('炸了'))
    const wrapper = mountDialog(false)

    await clickText(wrapper, '发布并生成链接')
    await flushPromises()

    expect(wrapper.emitted('updated')).toBeUndefined()
    expect(wrapper.text()).toContain('当前大屏尚未公开')
  })
})

/** 验证已公开大屏的链接展示、重新发布与撤回确认流程。 */
describe('已公开', () => {
  beforeEach(() => {
    vi.stubEnv('BASE_URL', '/ai/')
    vi.spyOn(shareApi, 'getDashboardPublication').mockResolvedValue({
      dashboardId: 'd1',
      isPublic: true,
      publicToken: 'tok-old',
      unpublishedTargets: [],
    })
  })

  /** 验证打开弹窗时加载并展示当前公开链接。 */
  it('打开时向发布面要一次当前链接，并把它显示出来', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    expect(wrapper.find('input').element.value).toBe(
      `${location.origin}/ai/public/tok-old`,
    )
  })

  /** 验证界面明确提示重新发布会使旧链接立即失效。 */
  it('界面上写清「重新发布会让旧链接立即失效」', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    expect(wrapper.text()).toContain('重新发布会生成新的公开链接')
    expect(wrapper.text()).toContain('原链接将立即失效')
  })

  /** 验证取消重新发布确认后不发起发布请求。 */
  it('重新发布先问一遍，答不换就一个请求都不发', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '重新发布')
    useConfirm().resolve(false)
    await flushPromises()

    expect(shareApi.publishDashboard).not.toHaveBeenCalled()
  })

  /** 验证确认重新发布后刷新并展示新链接。 */
  it('答应换新之后才发布，并换成新令牌', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '重新发布')
    useConfirm().resolve(true)
    await flushPromises()

    expect(shareApi.publishDashboard).toHaveBeenCalledWith('d1')
    expect(wrapper.find('input').element.value).toBe(
      `${location.origin}/ai/public/tok-new`,
    )
  })

  /** 验证确认撤回公开后切换状态并通知上层更新。 */
  it('撤回也先问一遍，答应后切回未公开态并 emit updated', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '撤回公开')
    useConfirm().resolve(true)
    await flushPromises()

    expect(shareApi.unpublishDashboard).toHaveBeenCalledWith('d1')
    expect(wrapper.emitted('updated')).toEqual([
      [{ dashboardId: 'd1', isPublic: false, publicToken: null }],
    ])
    expect(wrapper.text()).toContain('当前大屏尚未公开')
  })
})

/** 验证二次确认期间弹窗关闭后的安全取消行为。 */
describe('问确认的过程中弹窗被关掉', () => {
  beforeEach(() => {
    vi.stubEnv('BASE_URL', '/ai/')
    vi.spyOn(shareApi, 'getDashboardPublication').mockResolvedValue({
      dashboardId: 'd1',
      isPublic: true,
      publicToken: 'tok-old',
      unpublishedTargets: [],
    })
  })

  /** 验证弹窗关闭后确认重新发布不再执行发布。 */
  it('答「确定」也不发布——旧链接不该在人已经离开这个面之后被换掉', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '重新发布')
    await wrapper.setProps({ open: false, dashboard: null })
    useConfirm().resolve(true)
    await flushPromises()

    expect(shareApi.publishDashboard).not.toHaveBeenCalled()
  })

  /** 验证弹窗关闭后确认撤回不再执行撤回。 */
  it('撤回同理：弹窗已经不在了，就不许悄悄把链接关掉', async () => {
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '撤回公开')
    await wrapper.setProps({ open: false, dashboard: null })
    useConfirm().resolve(true)
    await flushPromises()

    expect(shareApi.unpublishDashboard).not.toHaveBeenCalled()
  })
})

/** 验证链接加载与重新发布并发时的结果一致性与错误处理。 */
describe('取当前链接与发布抢着写', () => {
  /** 验证迟到的旧查询结果不会覆盖新发布的公开链接。 */
  it('慢的那次读回来，不许把刚换发的新令牌盖回旧的', async () => {
    /** 释放挂起的发布态查询请求。 */
    let settle: (publication: DashboardPublicationState) => void = () =>
      undefined
    vi.spyOn(shareApi, 'getDashboardPublication').mockReturnValue(
      new Promise((resolve) => {
        settle = resolve
      }),
    )
    const wrapper = mountDialog(true)

    await clickText(wrapper, '重新发布')
    useConfirm().resolve(true)
    await flushPromises()
    settle({
      dashboardId: 'd1',
      isPublic: true,
      publicToken: 'tok-old',
      unpublishedTargets: [],
    })
    await flushPromises()

    expect(wrapper.find('input').element.value).toBe(
      `${location.origin}/ai/public/tok-new`,
    )
  })

  /** 验证当前链接加载失败时展示错误提示。 */
  it('读不出当前链接时说出来，而不是一直挂着「正在取」', async () => {
    vi.spyOn(shareApi, 'getDashboardPublication').mockRejectedValue(
      new Error('炸了'),
    )
    const wrapper = mountDialog(true)
    await flushPromises()

    expect(wrapper.text()).not.toContain('正在取')
    expect(wrapper.text()).toContain('当前公开链接加载失败')
  })
})

/** 验证公开链接复制操作与失败提示。 */
describe('复制链接', () => {
  beforeEach(() => {
    vi.stubEnv('BASE_URL', '/ai/')
    vi.spyOn(shareApi, 'getDashboardPublication').mockResolvedValue({
      dashboardId: 'd1',
      isPublic: true,
      publicToken: 'tok-old',
      unpublishedTargets: [],
    })
  })

  /** 验证点击复制链接时将当前公开地址写入剪贴板。 */
  it('走 copyText——现场是纯 HTTP，navigator.clipboard 在那里不存在', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '复制链接')

    expect(copy).toHaveBeenCalledWith(`${location.origin}/ai/public/tok-old`)
  })

  /** 验证复制失败时提示用户手动选中链接。 */
  it('复制失败时告诉人手动选中，而不是假装成功', async () => {
    vi.spyOn(clipboard, 'copyText').mockResolvedValue(false)
    mount(DtToastHost)
    const wrapper = mountDialog(true)
    await flushPromises()

    await clickText(wrapper, '复制链接')
    await flushPromises()

    expect(document.body.textContent).toContain('请手动选中')
  })
})
