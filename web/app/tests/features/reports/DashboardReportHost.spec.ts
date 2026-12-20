/** @fileoverview 大屏最新报告的公开路由拦截、只读权限、正文预览、警告与审计下载。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PERMISSION_CODES } from '@dt/contracts'
import Component from '@/features/reports/DashboardReportHost.vue'

const find = vi.hoisted(() => vi.fn())
const controls = vi.hoisted(() => ({
  anonymous: true,
  routeName: 'public-dashboard',
  permissions: new Set<string>(),
  previewBytes: vi.fn(),
  downloadBytesApi: vi.fn(),
  saveBytes: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({
    name: controls.routeName,
    meta: { anonymous: controls.anonymous },
  }),
}))
vi.mock('@/stores/auth', () => ({
  useAuthStore: () => ({
    can: (codes: readonly string[]) =>
      codes.every((code) => controls.permissions.has(code)),
  }),
}))
vi.mock('@/features/reports/scripts/latestReport', () => ({
  findLatestReport: find,
}))
vi.mock('@/api/reports', () => ({
  previewReportFile: controls.previewBytes,
  downloadReport: controls.downloadBytesApi,
}))
vi.mock('@/utils/downloadJson', () => ({
  downloadBytes: controls.saveBytes,
  toFileName: (value: string) => value,
}))

beforeEach(() => {
  controls.anonymous = true
  controls.routeName = 'public-dashboard'
  controls.permissions = new Set([
    PERMISSION_CODES.reportView,
    PERMISSION_CODES.reportRender,
  ])
  controls.previewBytes.mockResolvedValue(new Blob(['preview-docx']))
  controls.downloadBytesApi.mockResolvedValue(new Blob(['download-docx']))
})
afterEach(() => vi.clearAllMocks())

/** 验证公开大屏路由在已登录状态下也不会请求私有报告。 */
it('即使同源已登录，公开大屏（meta.anonymous / public-dashboard）绝不请求私有报告', async () => {
  const wrapper = mount(Component, {
    props: { templateCode: 'green', refreshSeconds: 30 },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('公开大屏不展示私有报告')
  expect(find).not.toHaveBeenCalled()
  wrapper.unmount()
})

/** 验证查看与渲染权限对只读预览、下载按钮及失败回退提示的控制。 */
it('仅具备 report:view 时可只读预览最新报告且隐藏下载按钮，具备 report:render 时可审计下载', async () => {
  controls.anonymous = false
  controls.routeName = 'dashboard-view'
  controls.permissions = new Set([PERMISSION_CODES.reportView])
  find.mockResolvedValue({
    name: '绿色生产月报',
    watermarkText: '内部资料',
    record: {
      id: 'latest',
      period: '2026-11',
      created_at: '2026-11-17T00:00:00Z',
      finished_at: null,
      warnings: ['历史数据提示'],
    },
  })
  const readonlyWrapper = mount(Component, {
    props: { templateCode: 'green', refreshSeconds: 0 },
    global: {
      stubs: {
        DocxPreview: { template: '<p>Word 原件与原位图表</p>' },
      },
    },
  })
  await flushPromises()
  expect(readonlyWrapper.text()).toContain('绿色生产月报')
  expect(readonlyWrapper.text()).toContain('2026-11')
  expect(readonlyWrapper.text()).toContain('Word 原件与原位图表')
  expect(readonlyWrapper.text()).toContain('报告提示（1）')
  expect(readonlyWrapper.get('details').attributes('open')).toBeUndefined()
  expect(controls.previewBytes).toHaveBeenCalledWith(
    'latest',
    expect.any(AbortSignal),
  )
  expect(readonlyWrapper.text()).not.toContain('下载 Word')
  readonlyWrapper.unmount()

  controls.permissions = new Set([
    PERMISSION_CODES.reportView,
    PERMISSION_CODES.reportRender,
  ])
  const wrapper = mount(Component, {
    props: { templateCode: 'green', refreshSeconds: 0 },
    global: {
      stubs: {
        DocxPreview: { template: '<p>Word 原件与原位图表</p>' },
      },
    },
  })
  await flushPromises()
  const download = wrapper
    .findAll('button')
    .find((button) => button.text().includes('下载 Word'))
  if (!download) throw new Error('下载按钮未显示')
  await download.trigger('click')
  await flushPromises()
  expect(controls.downloadBytesApi).toHaveBeenCalledWith('latest')
  expect(controls.saveBytes).toHaveBeenCalledWith(
    expect.any(Blob),
    '绿色生产月报-2026-11.docx',
  )
  find.mockRejectedValueOnce(new Error('unavailable'))
  const refresh = wrapper
    .findAll('button')
    .find((button) => button.text().includes('刷新'))
  if (!refresh) throw new Error('刷新按钮未显示')
  await refresh.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('保留上次成功读取的报告')
  wrapper.unmount()
})

/** 验证无成功记录时展示空态且无查看权限时不发起请求。 */
it('没有成功记录显示空态，没有查看权限时不请求报告', async () => {
  controls.anonymous = false
  controls.routeName = 'dashboard-view'
  find.mockResolvedValue(null)
  const wrapper = mount(Component, {
    props: { templateCode: '', refreshSeconds: 0 },
  })
  await flushPromises()
  expect(wrapper.text()).toContain('暂无成功生成的报告')
  wrapper.unmount()

  controls.permissions = new Set()
  find.mockClear()
  const denied = mount(Component, {
    props: { templateCode: 'green', refreshSeconds: 0 },
  })
  await flushPromises()
  expect(find).not.toHaveBeenCalled()
  expect(denied.text()).toContain('report:view')
  denied.unmount()
})
