/**
 * @fileoverview 素材库页列表展示、筛选分页、搜索、预览改名、上传下载与删除行为契约测试。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import {
  createMemoryHistory,
  createRouter,
  type LocationQueryRaw,
} from 'vue-router'

import {
  DtConfirmHost,
  DtFilePicker,
  DtPagination,
  DtToastHost,
  useConfirm,
  useToast,
} from '@dt/ui'

import type { Asset, AssetKindSpec } from '@/api/assets'
import AssetsPage from '@/pages/Assets/index.vue'
import AssetDetailDialog from '@/pages/Assets/components/AssetDetailDialog.vue'
import AssetReplaceUpload from '@/pages/Assets/components/AssetReplaceUpload.vue'
import AssetUploadDialog from '@/pages/Assets/components/AssetUploadDialog.vue'
import { ASSET_GALLERY_CONFIG } from '@/pages/Assets/scripts/assetsView'
import { useAuthStore } from '@/stores/auth'
import * as clipboard from '@/utils/clipboard'
import * as download from '@/utils/downloadJson'

const api = vi.hoisted(() => ({
  listAssets: vi.fn(),
  getAsset: vi.fn(),
  listModelEffects: vi.fn(),
  listAssetKinds: vi.fn(),
  uploadAsset: vi.fn(),
  deleteAsset: vi.fn(),
  renameAsset: vi.fn(),
  replaceAssetFile: vi.fn(),
}))

vi.mock('@/api/assets', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  ...api,
}))

vi.mock('@/pages/Assets/components/AssetModelViewer.vue', () => ({
  __esModule: true,
  default: { name: 'AssetModelViewer', template: '<div data-test="viewer" />' },
}))

vi.mock('@/pages/Assets/components/EffectWorkspaceDialog.vue', () => ({
  __esModule: true,
  default: {
    name: 'EffectWorkspaceDialog',
    props: ['modelValue', 'mode', 'asset', 'effect', 'returnToModelId'],
    emits: ['update:modelValue', 'returnToModel', 'saved'],
    template:
      '<div data-test="effect-workspace" :data-return-id="returnToModelId" @click="$emit(\'returnToModel\')">' +
      '<button type="button" data-test="effect-workspace-save" @click.stop="$emit(\'saved\', { id: \'efx-new\' })">保存方案</button>' +
      '</div>',
  },
}))

// 测试用素材类型目录夹具
const KINDS: AssetKindSpec[] = [
  {
    kind: 'image',
    label: '图片',
    contentTypes: ['image/png'],
    maxBytes: 8 * 1024 * 1024,
  },
  {
    kind: 'model',
    label: '三维模型',
    contentTypes: ['model/gltf-binary'],
    maxBytes: 256 * 1024 * 1024,
  },
]

/**
 * 构造测试用素材对象。
 * @param over 需要覆盖的素材字段
 */
function asset(over: Partial<Asset> = {}): Asset {
  return {
    id: '0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
    ref: 'asset:0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
    kind: 'image',
    name: '厂区俯视图.png',
    contentType: 'image/png',
    sizeBytes: 2 * 1024 * 1024,
    checksum: 'abc',
    createdAt: '2026-08-15T02:00:00.000Z',
    createdBy: 'demo-user',
    variants: [],
    ...over,
  }
}

/**
 * 生成超过单页数量的素材列表以验证下一页判定。
 * @param size 单页条数
 */
function pageWithNext(
  size = ASSET_GALLERY_CONFIG.image.defaultPageSize,
): Asset[] {
  return Array.from({ length: size + 1 }, (_unused, index) =>
    asset({
      id: `0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d${String(index).padStart(4, '0')}`,
      ref: `asset:0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d${String(index).padStart(4, '0')}`,
      name: `图 ${index}`,
    }),
  )
}

/**
 * 写入测试登录态与权限编码。
 * @param codes 授权权限编码列表
 */
function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'demo-user',
    permissions: codes,
    role_permissions: codes,
  } as never
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  vi.resetAllMocks()
  api.listAssetKinds.mockResolvedValue(KINDS)
  api.listAssets.mockResolvedValue([asset()])
  api.listModelEffects.mockResolvedValue([])
})

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/**
 * 按指定权限与查询参数挂载素材库页。
 * @param codes 授权权限编码列表
 * @param query 初始路由查询参数
 */
async function render(
  codes: string[] = ['asset:view', 'asset:manage'],
  query: LocationQueryRaw = {},
) {
  signIn(codes)
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/assets', name: 'assets', component: AssetsPage }],
  })
  await router.push({ name: 'assets', query })
  const wrapper = mount(AssetsPage, {
    global: { plugins: [router], stubs: { RouterLink: true } },
  })
  await flushPromises()
  return wrapper
}

/**
 * 挂载素材库页及全局确认、提示宿主。
 * @param codes 授权权限编码列表
 */
async function renderWithHosts(codes?: string[]) {
  const wrapper = await render(codes)
  mount(DtConfirmHost)
  mount(DtToastHost)
  await flushPromises()
  return wrapper
}

/**
 * 打开素材上传弹窗并返回对应组件包装器。
 * @param wrapper 已挂载的素材库页包装器
 */
async function openUpload(wrapper: Awaited<ReturnType<typeof render>>) {
  const trigger = wrapper
    .findAll('button')
    .find((node) => node.text() === '上传素材')
  if (trigger === undefined) throw new Error('缺少上传入口')
  await trigger.trigger('click')
  await flushPromises()
  return wrapper.getComponent(AssetUploadDialog)
}

/**
 * 打开首条素材的详情弹窗。
 * @param wrapper 已挂载的素材库页包装器
 */
async function openAssetDetail(wrapper: Awaited<ReturnType<typeof render>>) {
  await wrapper.get('[aria-label="预览"]').trigger('click')
  await flushPromises()
}

/**
 * 打开详情并触发删除确认弹窗。
 * @param wrapper 已挂载的素材库页包装器
 */
async function openDelete(wrapper: Awaited<ReturnType<typeof render>>) {
  await openAssetDetail(wrapper)
  const button = document.body.querySelector('[aria-label="删除"]')
  if (!(button instanceof HTMLElement)) throw new Error('缺少详情删除入口')
  button.click()
  await flushPromises()
}

/**
 * 点击文档中匹配指定文案的首个按钮。
 * @param text 按钮文案片段
 */
async function clickInConfirm(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((node) =>
    node.textContent?.includes(text),
  )
  button?.click()
  await flushPromises()
}

/** 点击详情中的保存名称按钮。 */
async function clickSave(): Promise<void> {
  const button = document.querySelector('[aria-label="保存名称"]')
  if (button instanceof HTMLElement) button.click()
  await flushPromises()
}

/**
 * 点击文档中匹配指定文案的最后一个按钮。
 * @param text 按钮文案片段
 */
async function clickLast(text: string): Promise<void> {
  const buttons = [...document.querySelectorAll('button')].filter((node) =>
    node.textContent?.includes(text),
  )
  buttons.at(-1)?.click()
  await flushPromises()
}

/** 验证素材库列表展示、分类切换、分页与权限控制。 */
describe('素材库页', () => {
  /** 验证列表展示素材名称、大小、上传时间与上传人。 */
  it('列出名称、大小、上传时间与上传人', async () => {
    const wrapper = await render()
    expect(wrapper.text()).toContain('厂区俯视图.png')
    expect(wrapper.text()).toContain('2 MB')
    expect(wrapper.text()).toContain('demo-user')
  })

  /** 验证默认加载图片分类并携带对应分页参数。 */
  it('默认进图片类，且按图片卡片密度带上分页参数', async () => {
    await render()
    expect(api.listAssets).toHaveBeenCalledWith('image', {
      limit: 41,
      offset: 0,
      q: '',
    })
  })

  /** 验证初始链接携带的类型与搜索词在首屏生效。 */
  it('打开共享链接时首屏使用地址中的素材类型、搜索词与对应分页条数', async () => {
    await render(undefined, { kind: 'model', q: '厂房' })
    expect(api.listAssets).toHaveBeenCalledTimes(1)
    expect(api.listAssets).toHaveBeenCalledWith('model', {
      limit: 25,
      offset: 0,
      q: '厂房',
    })
  })

  /** 验证路由筛选变化时同步更新列表、搜索框与分页参数。 */
  it('从历史链接切入另一个筛选时同步列表、输入框与对应分页条数', async () => {
    const wrapper = await render()
    await wrapper.vm.$router.push({
      name: 'assets',
      query: { kind: 'model', q: '设备区' },
    })
    await flushPromises()

    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 25,
      offset: 0,
      q: '设备区',
    })
    const input = wrapper.get<HTMLInputElement>('[aria-label="按名称搜索素材"]')
    expect(input.element.value).toBe('设备区')
  })

  /** 验证各素材类型匹配独立卡片宽度并记忆分页条数。 */
  it('按图标/图片/模型匹配自适应卡片最小宽度与每页条数，且记住各类型自选条数', async () => {
    api.listAssets.mockResolvedValue([
      asset({ kind: 'icon', name: '泵.svg', contentType: 'image/svg+xml' }),
    ])
    const wrapper = await render(undefined, { kind: 'icon' })

    expect(api.listAssets).toHaveBeenCalledTimes(1)
    expect(api.listAssets).toHaveBeenCalledWith('icon', {
      limit: 61,
      offset: 0,
      q: '',
    })
    expect(wrapper.get('.dt-data-view__grid').classes()).toContain(
      'is-cols-auto',
    )
    expect(wrapper.get('.dt-data-view__grid').attributes('style')).toContain(
      '--dt-card-min: 9.5rem',
    )
    expect(wrapper.getComponent(DtPagination).props('sizeOptions')).toEqual([
      30, 60, 120, 180,
    ])

    wrapper.getComponent(DtPagination).vm.$emit('update:size', 120)
    await flushPromises()
    expect(api.listAssets).toHaveBeenLastCalledWith('icon', {
      limit: 121,
      offset: 0,
      q: '',
    })

    api.listAssets.mockResolvedValue([asset({ kind: 'image' })])
    const imageTab = wrapper
      .findAll('button')
      .find((node) => node.text().includes('图片'))
    await imageTab?.trigger('click')
    await flushPromises()
    expect(api.listAssets).toHaveBeenLastCalledWith('image', {
      limit: 41,
      offset: 0,
      q: '',
    })
    expect(wrapper.get('.dt-data-view__grid').attributes('style')).toContain(
      '--dt-card-min: 12rem',
    )
    expect(wrapper.getComponent(DtPagination).props('sizeOptions')).toEqual([
      20, 40, 80, 120,
    ])

    api.listAssets.mockResolvedValue([asset({ kind: 'icon', name: '泵.svg' })])
    const iconTab = wrapper
      .findAll('button')
      .find((node) => node.text().includes('图标'))
    await iconTab?.trigger('click')
    await flushPromises()
    expect(api.listAssets).toHaveBeenLastCalledWith('icon', {
      limit: 121,
      offset: 0,
      q: '',
    })

    for (const cfg of Object.values(ASSET_GALLERY_CONFIG)) {
      expect(cfg.pageSizeOptions).toContain(cfg.defaultPageSize)
      for (const option of cfg.pageSizeOptions) {
        expect(option + 1).toBeLessThanOrEqual(200)
      }
    }
  })

  /** 验证类型标签来自服务端类型目录。 */
  it('类型标签取服务端目录，不在前端另抄一份', async () => {
    const wrapper = await render()
    expect(wrapper.text()).toContain('三维模型')
  })

  /** 验证上传文件大小限制来自服务端类型目录。 */
  it('上传的大小闸来自服务端的类型目录', async () => {
    const wrapper = await render()
    await openUpload(wrapper)
    expect(document.body.textContent).toContain('单个文件最大 8 MB')
  })

  /** 验证图片条目使用预览地址渲染。 */
  it('图片给出 /oss/ 上的预览地址', async () => {
    const wrapper = await render()
    expect(wrapper.find('img').attributes('src')).toBe(
      '/oss/images/0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
    )
  })

  /** 验证模型条目渲染占位图标而非图片元素。 */
  it('模型没有缩略图，画占位图标而不是一个碎图', async () => {
    api.listAssets.mockResolvedValue([
      asset({ kind: 'model', name: '主厂房.glb' }),
    ])
    const wrapper = await render()
    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.text()).toContain('主厂房.glb')
  })

  /** 验证切换素材类型后重置至第一页请求。 */
  it('切类型会按新类型重新从第一页取', async () => {
    const wrapper = await render(undefined, { embed: '1' })
    const tab = wrapper
      .findAll('button')
      .find((node) => node.text().includes('三维模型'))
    await tab?.trigger('click')
    await flushPromises()
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 25,
      offset: 0,
      q: '',
    })
    expect(wrapper.vm.$router.currentRoute.value.query).toEqual({
      embed: '1',
      kind: 'model',
    })
  })

  /** 验证卡片与表格视图均复制稳定素材引用。 */
  it.each(['卡片视图', '表格视图'])(
    '%s 复制稳定的 asset: 引用',
    async (label) => {
      const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
      const wrapper = await render()
      await wrapper.get(`[aria-label="${label}"]`).trigger('click')
      await wrapper.find('[aria-label="复制引用"]').trigger('click')
      await flushPromises()
      expect(copy).toHaveBeenCalledWith(
        'asset:0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
      )
    },
  )

  /** 验证只读权限账号不显示上传与删除入口。 */
  it('只读账号没有上传与删除入口', async () => {
    const wrapper = await render(['asset:view'])
    expect(wrapper.text()).not.toContain('上传素材')
    expect(wrapper.find('[aria-label="删除"]').exists()).toBe(false)
  })

  /** 验证管理权限账号可上传并在详情中删除。 */
  it('管理账号可上传，删除入口位于详情', async () => {
    const wrapper = await render()
    expect(wrapper.text()).toContain('上传素材')
    expect(wrapper.find('[aria-label="删除"]').exists()).toBe(false)
    await openAssetDetail(wrapper)
    expect(document.body.querySelector('[aria-label="删除"]')).not.toBeNull()
  })

  /** 验证取消删除确认时不发起删除请求。 */
  it('删除要二次确认，取消则什么都不做', async () => {
    const wrapper = await renderWithHosts()
    await openDelete(wrapper)
    await clickInConfirm('取消')
    expect(api.deleteAsset).not.toHaveBeenCalled()
  })

  /** 验证删除确认框提示关联引用影响。 */
  it('永久删除确认提示已有大屏和孪生引用的影响', async () => {
    const wrapper = await renderWithHosts()
    await openDelete(wrapper)
    expect(document.body.textContent).toContain(
      '引用该素材的大屏和孪生场景将无法加载此素材',
    )
  })

  /** 验证确认删除后调用接口并从列表中移除素材。 */
  it('确认后删掉并从列表里去掉', async () => {
    api.deleteAsset.mockResolvedValue(undefined)
    const wrapper = await renderWithHosts()
    await openDelete(wrapper)
    await clickLast('删除')
    expect(api.deleteAsset).toHaveBeenCalledWith(
      '0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
    )
    expect(wrapper.text()).not.toContain('厂区俯视图.png')
  })

  /** 验证删除失败错误不会串显至另一素材详情弹窗。 */
  it.each([
    { when: '打开前', failBeforeOpen: true },
    { when: '打开后', failBeforeOpen: false },
  ])(
    '删除失败发生在另一素材详情$when时，不在另一素材详情显示',
    async ({ failBeforeOpen }) => {
      const id = 'b9dca3d1-0c82-46f0-b83a-cf3c81f9d781'
      api.listAssets.mockResolvedValue([
        asset(),
        asset({ id, ref: `asset:${id}`, name: '第二张图.png' }),
      ])
      /**
       * 触发当前挂起的删除请求失败回调。
       * @param error 删除失败错误对象
       */
      let rejectDelete: (error: Error) => void = () => undefined
      api.deleteAsset.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectDelete = reject
          }),
      )
      const wrapper = await renderWithHosts()
      const error = '该图片删除失败'
      await openDelete(wrapper)
      await clickLast('删除')
      if (failBeforeOpen) {
        rejectDelete(new Error(error))
        await flushPromises()
        expect(
          document.querySelector('[role="dialog"]')?.textContent,
        ).toContain(error)
      }

      await clickInConfirm('关闭')
      await wrapper.get('[title="预览 第二张图.png"]').trigger('click')
      if (!failBeforeOpen) rejectDelete(new Error(error))
      await flushPromises()

      const detail = document.querySelector('[role="dialog"]')
      expect(detail?.textContent).toContain('第二张图.png')
      expect(detail?.textContent).not.toContain(error)
    },
  )

  /** 验证不足一页时禁用下一页按钮。 */
  it('渲染分页器，不足一页时禁用「下一页」', async () => {
    const wrapper = await render()
    const nav = wrapper.get('nav[aria-label="素材分页"]')
    expect(nav.text()).toContain('第 1 页 · 本页 1 条')
    const next = nav
      .findAll('button')
      .find((node) => node.text().includes('下一页'))
    expect(next?.attributes('disabled')).toBeDefined()
  })

  /** 验证翻页与调整每页条数时按对应偏移请求数据。 */
  it('存在下一页时点「下一页」与切换每页条数按页偏移取数', async () => {
    api.listAssets.mockResolvedValueOnce(pageWithNext(40))
    const wrapper = await render()
    expect(wrapper.text()).toContain('第 1 页 · 本页 40 项')
    expect(wrapper.text()).not.toContain('图 40')

    api.listAssets.mockResolvedValueOnce([asset({ name: '第 41 张' })])
    const nav = wrapper.get('nav[aria-label="素材分页"]')
    const next = nav
      .findAll('button')
      .find((node) => node.text().includes('下一页'))
    await next?.trigger('click')
    await flushPromises()

    expect(api.listAssets).toHaveBeenLastCalledWith('image', {
      limit: 41,
      offset: 40,
      q: '',
    })
    expect(wrapper.text()).toContain('第 41 张')
    expect(wrapper.text()).toContain('第 2 页 · 本页 1 项')

    api.listAssets.mockResolvedValueOnce([asset({ name: '新每页首条' })])
    wrapper.getComponent(DtPagination).vm.$emit('update:size', 80)
    await flushPromises()
    expect(api.listAssets).toHaveBeenLastCalledWith('image', {
      limit: 81,
      offset: 0,
      q: '',
    })
    expect(wrapper.text()).toContain('第 1 页 · 本页 1 项')
  })

  /** 验证列表请求失败后可按原筛选条件重试。 */
  it.each(['', '施工图'])('列表取不到时可按原条件重试：%s', async (q) => {
    api.listAssets.mockRejectedValueOnce(new Error('素材服务连不上'))
    const wrapper = await render(undefined, { kind: 'model', q })
    expect(wrapper.text()).toContain('素材服务连不上')
    expect(wrapper.text()).not.toContain('这一类还没有素材')
    expect(wrapper.text()).not.toContain('没有名字含')

    const retry = wrapper
      .findAll('button')
      .find((node) => node.text() === '重试')
    if (!retry) throw new Error('缺少列表重试按钮')
    await retry.trigger('click')
    await flushPromises()

    expect(api.listAssets).toHaveBeenCalledTimes(2)
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 25,
      offset: 0,
      q,
    })
    expect(wrapper.text()).toContain('厂区俯视图.png')
    expect(wrapper.text()).not.toContain('素材服务连不上')
  })

  /** 验证翻页失败时保留当前页并支持重试目标页。 */
  it('翻页失败时保留当前页内容，重试按目标页重新取数', async () => {
    api.listAssets.mockResolvedValueOnce(pageWithNext(40))
    api.listAssets.mockRejectedValueOnce(new Error('后一页素材取不到'))
    api.listAssets.mockResolvedValueOnce([asset({ name: '第 41 张' })])
    const wrapper = await render()
    const next = wrapper
      .get('nav[aria-label="素材分页"]')
      .findAll('button')
      .find((node) => node.text() === '下一页')
    if (!next) throw new Error('缺少下一页按钮')
    await next.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('图 0')
    expect(wrapper.text()).toContain('后一页素材取不到')

    const retry = wrapper
      .findAll('button')
      .find((node) => node.text() === '重试')
    if (!retry) throw new Error('缺少后一页重试按钮')
    await retry.trigger('click')
    await flushPromises()

    expect(api.listAssets).toHaveBeenCalledTimes(3)
    expect(api.listAssets).toHaveBeenLastCalledWith('image', {
      limit: 41,
      offset: 40,
      q: '',
    })
    expect(wrapper.text()).toContain('第 41 张')
    expect(wrapper.text()).not.toContain('后一页素材取不到')
  })
})

/** 验证素材搜索、清空与空态提示。 */
describe('搜索', () => {
  /** 验证清空搜索后立即重载并移除搜索参数。 */
  it('清空搜索立即重取当前类型并移除该搜索参数', async () => {
    const wrapper = await render(undefined, {
      kind: 'icon',
      q: '设备',
      embed: '1',
    })
    const clear = wrapper
      .findAll('button')
      .find((node) => node.text() === '清空搜索')
    if (clear === undefined) throw new Error('缺少清空搜索入口')
    await clear.trigger('click')
    await flushPromises()
    expect(api.listAssets).toHaveBeenLastCalledWith('icon', {
      limit: 61,
      offset: 0,
      q: '',
    })
    expect(wrapper.vm.$router.currentRoute.value.query).toEqual({
      kind: 'icon',
      embed: '1',
    })
  })

  /** 验证输入关键词防抖后去除首尾空白发起请求。 */
  it('敲完字（防抖到点）按关键词重取，并把空白收掉', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await render()
      const box = wrapper.find('[aria-label="按名称搜索素材"]')
      await box.setValue('  机组  ')
      await vi.advanceTimersByTimeAsync(400)

      expect(api.listAssets).toHaveBeenLastCalledWith('image', {
        limit: 41,
        offset: 0,
        q: '机组',
      })
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证连续输入期间仅发送最后一次搜索请求。 */
  it('连着敲只发最后那一次', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await render()
      const before = api.listAssets.mock.calls.length
      const box = wrapper.find('[aria-label="按名称搜索素材"]')
      await box.setValue('机')
      await box.setValue('机组')
      await vi.advanceTimersByTimeAsync(400)

      expect(api.listAssets.mock.calls.length - before).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  /** 验证搜索无结果时展示搜索空态提示。 */
  it('搜不到时的空态说的是「没搜着」而不是「这一类是空的」', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = await render()
      api.listAssets.mockResolvedValue([])
      await wrapper.find('[aria-label="按名称搜索素材"]').setValue('查无此物')
      await vi.advanceTimersByTimeAsync(400)
      await flushPromises()

      expect(wrapper.text()).toContain('未找到名称包含「查无此物」的素材')
    } finally {
      vi.useRealTimers()
    }
  })
})

/** 验证素材详情展示与重命名交互。 */
describe('详情与改名', () => {
  /** 挂载页并打开首条素材详情弹窗。 */
  async function openDetail() {
    const wrapper = await renderWithHosts()
    await wrapper.find('[aria-label="预览"]').trigger('click')
    await flushPromises()
    return wrapper
  }

  /** 验证详情弹窗展示引用、校验和与内容类型。 */
  it('点预览打开详情，里面有引用、校验和与内容类型', async () => {
    await openDetail()

    const text = document.body.textContent ?? ''
    expect(text).toContain('asset:0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f')
    expect(text).toContain('image/png')
    expect(text).toContain('abc')
  })

  /** 验证详情弹窗中图片使用原件预览地址。 */
  it('图片在详情里画的是 /oss/ 上的原件', async () => {
    await openDetail()

    const images = [...document.body.querySelectorAll('img')].map((node) =>
      node.getAttribute('src'),
    )
    expect(images).toContain('/oss/images/0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f')
  })

  /** 验证详情弹窗中模型渲染三维查看器。 */
  it('模型在详情里走三维查看器，而不是一个必然裂开的 img', async () => {
    api.listAssets.mockResolvedValue([
      asset({ kind: 'model', name: '主厂房.glb' }),
    ])
    await openDetail()

    expect(document.body.querySelector('[data-test="viewer"]')).not.toBeNull()
  })

  /** 验证改名成功后同步更新列表与详情标题。 */
  it('改名调 PATCH，并把这一行与详情的标题一起换掉', async () => {
    api.renameAsset.mockResolvedValue(asset({ name: '新名.png' }))
    const wrapper = await openDetail()

    const input = document.body.querySelector('input[type="text"]')
    if (!(input instanceof HTMLInputElement)) throw new Error('没有改名输入框')
    input.value = '新名.png'
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    await clickSave()

    expect(api.renameAsset).toHaveBeenCalledWith(
      '0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
      '新名.png',
    )
    expect(wrapper.text()).toContain('新名.png')
  })

  /** 验证名称为空白时禁止提交改名。 */
  it('名字清空时保存键是禁用的，不许把一行素材改成没有名字', async () => {
    await openDetail()

    const input = document.body.querySelector('input[type="text"]')
    if (!(input instanceof HTMLInputElement)) throw new Error('没有改名输入框')
    input.value = '   '
    input.dispatchEvent(new Event('input'))
    await flushPromises()
    await clickSave()

    expect(api.renameAsset).not.toHaveBeenCalled()
  })

  /** 验证未修改名称时不显示保存按钮。 */
  it('没改动时不出现保存键——省得用户先分辨它为什么是灰的', async () => {
    await openDetail()

    expect(document.body.textContent).toContain('显示名')
    expect(document.querySelector('[aria-label="保存名称"]')).toBeNull()
  })

  /** 验证只读账号在详情中不可改名或删除。 */
  it('只读账号在详情里没有改名与删除', async () => {
    const wrapper = await render(['asset:view'])
    mount(DtConfirmHost)
    await wrapper.find('[aria-label="预览"]').trigger('click')
    await flushPromises()

    expect(document.body.textContent).not.toContain('显示名')
    expect(document.body.querySelector('input[type="text"]')).toBeNull()
  })
})

/** 验证素材上传、原件下载与详情快捷操作。 */
describe('上传与下载', () => {
  const file = new File(['x'], '新图.png', { type: 'image/png' })

  /**
   * 通过上传弹窗提交测试文件。
   * @param wrapper 已挂载的素材库页包装器
   */
  async function submitFile(
    wrapper: Awaited<ReturnType<typeof render>>,
  ): Promise<void> {
    const dialog = await openUpload(wrapper)
    dialog.getComponent(DtFilePicker).vm.$emit('select', [file])
    await flushPromises()
    await clickInConfirm('开始上传')
  }

  /** 验证上传成功后刷新列表并保留上传结果状态。 */
  it('入库后按当前条件刷新素材列表，保留队列结果', async () => {
    const saved = asset({ id: 'fresh', name: '新图.png' })
    api.uploadAsset.mockResolvedValue(saved)
    const wrapper = await renderWithHosts()
    api.listAssets.mockResolvedValue([saved, asset()])

    await submitFile(wrapper)

    expect(api.uploadAsset).toHaveBeenCalled()
    expect(wrapper.text()).toContain('新图.png')
    expect(document.body.textContent).toContain('已入库')
    expect(api.listAssets).toHaveBeenCalledTimes(2)
  })

  /** 验证搜索状态下上传保留关键词并重载搜索第一页。 */
  it('搜索期间上传保留关键词，并重新取回该搜索的第一页', async () => {
    api.uploadAsset.mockResolvedValue(asset({ id: 'fresh', name: '新图.png' }))
    const wrapper = await render(undefined, { q: '厂区' })
    /**
     * 结束挂起的列表刷新请求。
     * @param rows 返回的素材列表
     */
    let finishRefresh: (rows: Asset[]) => void = () => undefined
    api.listAssets.mockReturnValueOnce(
      new Promise<Asset[]>((resolve) => {
        finishRefresh = resolve
      }),
    )
    await submitFile(wrapper)

    expect(api.listAssets).toHaveBeenCalledTimes(2)
    expect(api.listAssets).toHaveBeenLastCalledWith('image', {
      limit: 41,
      offset: 0,
      q: '厂区',
    })
    expect(wrapper.text()).not.toContain('新图.png')
    finishRefresh([asset()])
    await flushPromises()
  })

  /** 验证上传失败时保留条目并展示失败原因。 */
  it('上传失败时那一条留在队列里说出原因，而不是无声无息', async () => {
    api.uploadAsset.mockRejectedValue(new Error('图片最大 16 MB'))
    const wrapper = await renderWithHosts()

    await submitFile(wrapper)

    expect(document.body.textContent).toContain('图片最大 16 MB')
  })

  /** 验证下载操作使用原件地址与素材文件名。 */
  it('下载给的是 /oss/ 上的原件地址，不是引用串', async () => {
    const saved = vi.spyOn(download, 'downloadUrl').mockImplementation(() => {})
    const wrapper = await render()

    await wrapper.find('[aria-label="下载原件"]').trigger('click')

    expect(saved).toHaveBeenCalledWith(
      '/oss/images/0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
      '厂区俯视图.png',
    )
  })

  /** 验证详情弹窗内的复制与删除操作作用于当前素材。 */
  it('详情里的三个动作落在正看着的那一个上', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
    api.deleteAsset.mockResolvedValue(undefined)
    const wrapper = await renderWithHosts()
    await wrapper.find('[aria-label="预览"]').trigger('click')
    await flushPromises()

    await clickInConfirm('复制引用')
    expect(copy).toHaveBeenCalledWith(
      'asset:0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
    )

    const deleteButton = document.body.querySelector('[aria-label="删除"]')
    if (!(deleteButton instanceof HTMLElement))
      throw new Error('缺少详情删除入口')
    deleteButton.click()
    await flushPromises()
    await clickLast('删除')
    expect(api.deleteAsset).toHaveBeenCalledWith(
      '0f9f0a2e-4a3b-4c1d-9f2e-8b7a6c5d4e3f',
    )
    expect(document.body.textContent).not.toContain('校验和')
  })
})

/** 验证替换上传保留模型名称与引用并更新文件元数据。 */
it('详情重新上传后更新同一行，标题和引用不变', async () => {
  const original = asset({ kind: 'model', name: '主厂房.glb' })
  api.listAssets.mockResolvedValue([original])
  api.replaceAssetFile.mockResolvedValue({
    ...original,
    checksum: 'updated',
    sizeBytes: 1024,
  })
  const wrapper = await renderWithHosts()
  await wrapper.find('[aria-label="预览"]').trigger('click')
  await flushPromises()
  wrapper
    .findComponent(AssetReplaceUpload)
    .findComponent(DtFilePicker)
    .vm.$emit('select', [new File(['new'], '新版本.glb')])
  await flushPromises()
  await clickInConfirm('确认替换')
  expect(wrapper.text()).toContain('主厂房.glb')
  expect(document.body.textContent).toContain('updated')
  expect(document.body.textContent).toContain('模型已替换，名称与引用保持不变')
  expect(api.listAssets).toHaveBeenCalledTimes(1)
})

/** 验证只读用户不显示模型重新上传入口。 */
it('只读用户没有模型重新上传入口', async () => {
  api.listAssets.mockResolvedValue([asset({ kind: 'model' })])
  const wrapper = await render(['asset:view'])
  await wrapper.find('[aria-label="预览"]').trigger('click')
  await flushPromises()
  expect(document.body.textContent).not.toContain('重新上传模型')
})

/** 验证通过深链打开模型详情并在关闭后清理地址参数。 */
it('支持 ?kind=model&assetId=<id> 深链直达非首页模型详情并在关闭后清理地址栏', async () => {
  const deepModel = asset({
    id: 'deep-model-99',
    ref: 'asset:deep-model-99',
    kind: 'model',
    name: '深链冷水机.glb',
  })
  api.listAssets.mockResolvedValue([
    asset({ kind: 'model', name: '首页模型.glb' }),
  ])
  api.getAsset.mockResolvedValueOnce(deepModel)

  const wrapper = await render(undefined, {
    kind: 'model',
    assetId: 'deep-model-99',
  })
  expect(api.getAsset).toHaveBeenCalledWith(
    'deep-model-99',
    expect.any(AbortSignal),
  )
  expect(document.body.textContent).toContain('深链冷水机.glb')

  const closeBtn = [...document.body.querySelectorAll('button')].find(
    (b) => (b.textContent ?? '').trim() === '关闭',
  )
  closeBtn?.click()
  await flushPromises()
  expect(wrapper.vm.$router.currentRoute.value.query.assetId).toBeUndefined()
})

/** 验证从模型详情跳转特效工作台与返回重开详情的切换流程。 */
it('从模型详情进入统一特效工作台时先卸载详情再挂载工作台，返回后重开详情', async () => {
  const model = asset({
    id: 'm-transition',
    ref: 'asset:m-transition',
    kind: 'model',
    name: '过渡测试模型.glb',
  })
  api.listAssets.mockResolvedValue([model])
  const wrapper = await render(undefined, { kind: 'model' })

  await wrapper.find('[aria-label="预览"]').trigger('click')
  await flushPromises()
  expect(wrapper.findComponent(AssetDetailDialog).props('modelValue')).toBe(
    true,
  )
  expect(wrapper.find('[data-test="effect-workspace"]').exists()).toBe(false)

  wrapper.findComponent(AssetDetailDialog).vm.$emit('createEffect')
  await flushPromises()

  expect(wrapper.findComponent(AssetDetailDialog).props('modelValue')).toBe(
    false,
  )
  const ws = wrapper.find('[data-test="effect-workspace"]')
  expect(ws.exists()).toBe(true)
  expect(ws.attributes('data-return-id')).toBe('m-transition')

  await ws.trigger('click')
  await flushPromises()

  expect(wrapper.find('[data-test="effect-workspace"]').exists()).toBe(false)
  expect(wrapper.findComponent(AssetDetailDialog).props('modelValue')).toBe(
    true,
  )
})

/** 验证模型特效增删或工作台保存后刷新素材列表并同步画廊特效计数徽章。 */
it('模型详情增删特效及工作台保存后刷新素材列表并同步卡片特效计数徽章', async () => {
  const modelZero = asset({
    id: 'm-badge',
    ref: 'asset:m-badge',
    kind: 'model',
    name: '冷却塔.glb',
    effectCount: 0,
  })
  const modelOne = { ...modelZero, effectCount: 1 }
  const modelTwo = { ...modelZero, effectCount: 2 }

  api.listAssets.mockResolvedValueOnce([modelZero])
  const wrapper = await render(undefined, { kind: 'model' })
  expect(wrapper.text()).not.toContain('含 1 套特效')

  await wrapper.find('[aria-label="预览"]').trigger('click')
  await flushPromises()

  api.listAssets.mockResolvedValueOnce([modelOne])
  wrapper.findComponent(AssetDetailDialog).vm.$emit('effectsChanged')
  await flushPromises()
  expect(api.listAssets).toHaveBeenCalledTimes(2)
  expect(wrapper.text()).toContain('含 1 套特效')

  wrapper.findComponent(AssetDetailDialog).vm.$emit('createEffect')
  await flushPromises()
  api.listAssets.mockResolvedValueOnce([modelTwo])
  await wrapper.get('[data-test="effect-workspace-save"]').trigger('click')
  await flushPromises()
  expect(api.listAssets).toHaveBeenCalledTimes(3)
  expect(wrapper.text()).toContain('含 2 套特效')
})
