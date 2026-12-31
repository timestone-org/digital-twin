/** @fileoverview 素材挑选弹窗契约测试，覆盖选用、打开关闭、删除限制、预选、缩略图、翻页搜索与权限显隐。 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useConfirm } from '@dt/ui'

import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'
import { useAuthStore } from '@/stores/auth'

/**
 * 为当前测试用户授予指定权限码。
 * @param codes 权限码列表
 */
function grant(codes: string[]): void {
  useAuthStore().user = { permissions: codes } as never
}

const api = vi.hoisted(() => ({
  listAssets: vi.fn(),
  listAssetKinds: vi.fn(),
  uploadAsset: vi.fn(),
  deleteAsset: vi.fn(),
}))

vi.mock('@/api/assets', () => api)

const ID = '0192f0aa-0000-7000-8000-000000000001' // 示例素材标识

// 示例模型素材记录
const ASSET = {
  id: ID,
  ref: `asset:${ID}`,
  kind: 'model' as const,
  name: '机组.glb',
  contentType: 'model/gltf-binary',
  sizeBytes: 2048,
  checksum: 'x',
  createdAt: '2026-08-15T00:00:00.000Z',
  createdBy: 'me',
}

enableAutoUnmount(afterEach)

afterEach(() => {
  useConfirm().resolve(false)
})

let pinia: ReturnType<typeof createPinia>

/**
 * 挂载素材挑选弹窗并等待异步请求完成。
 * @param open 弹窗初始打开状态
 * @param extra 额外透传的组件属性
 */
async function render(
  open = true,
  extra: { kind?: 'model' | 'image'; current?: string } = {},
) {
  const wrapper = mount(AssetPickerDialog, {
    props: { modelValue: open, kind: 'model' as const, ...extra },
    attachTo: document.body,
    global: { plugins: [pinia] },
  })
  await flushPromises()
  return wrapper
}

/**
 * 在页面中按选择器查找目标元素，未找到时抛错。
 * @param selector 目标 CSS 选择器
 */
function query(selector: string): HTMLElement {
  const found = document.body.querySelector(selector)
  if (!(found instanceof HTMLElement)) {
    throw new Error(`body 里没有 ${selector}`)
  }
  return found
}

/**
 * 按可见文案查找弹窗中的按钮。
 * @param text 按钮文案
 */
function buttonByText(text: string): HTMLElement {
  const found = [...document.body.querySelectorAll('button')].find(
    (item) => (item.textContent ?? '').trim() === text,
  )
  if (found === undefined) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

/**
 * 点击目标元素并等待异步状态刷新完成。
 * @param element 待点击的元素
 */
async function click(element: HTMLElement): Promise<void> {
  element.click()
  await flushPromises()
}

beforeEach(() => {
  vi.resetAllMocks()
  pinia = createPinia()
  setActivePinia(pinia)
  grant(['asset:view', 'asset:manage'])
  api.listAssetKinds.mockResolvedValue([
    {
      kind: 'model',
      label: '三维模型',
      contentTypes: ['model/gltf-binary'],
      maxBytes: 1024 * 1024,
    },
  ])
  api.listAssets.mockResolvedValue([ASSET])
})

/** 素材选用相关契约。 */
describe('选用', () => {
  /** 验证确认选用后输出素材引用而非地址。 */
  it('交出的是引用而不是地址', async () => {
    const wrapper = await render()
    await click(query('.dt-assets__item'))

    await click(buttonByText('选用'))

    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(`asset:${ID}`)
  })

  /** 验证未选中素材时禁用确认按钮且不触发选用事件。 */
  it('没选中时确认键是禁用的，不许写进一个空引用', async () => {
    const wrapper = await render()

    expect(buttonByText('选用').hasAttribute('disabled')).toBe(true)
    expect(wrapper.emitted('pick')).toBeUndefined()
  })

  /** 验证确认选用后触发关闭弹窗。 */
  it('选用之后把窗关上', async () => {
    const wrapper = await render()
    await click(query('.dt-assets__item'))

    await click(buttonByText('选用'))

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })

  /** 验证选中项标记当前状态而未选中项不设置该属性。 */
  it('选中的那条标 aria-current，未选中不落属性', async () => {
    await render()
    const item = query('.dt-assets__item')
    expect(item.getAttribute('aria-current')).toBeNull()

    await click(item)

    expect(item.getAttribute('aria-current')).toBe('true')
    expect(item.classList.contains('is-active')).toBe(true)
  })
})

/** 弹窗打开与关闭相关契约。 */
describe('打开与关闭', () => {
  /** 验证弹窗关闭时不请求素材列表。 */
  it('关着时不去拉列表', async () => {
    await render(false)

    expect(api.listAssets).not.toHaveBeenCalled()
  })

  /** 验证弹窗打开时按素材类型拉取第一页数据。 */
  it('打开时按当前类型拉第一页', async () => {
    await render()

    expect(api.listAssets).toHaveBeenCalledWith('model', {
      limit: 50,
      offset: 0,
      q: '',
    })
  })

  /** 验证列表加载失败时显示错误并支持重试恢复预选。 */
  it('读取失败显示原因与重试，成功后预选当前引用', async () => {
    api.listAssets.mockRejectedValueOnce(new Error('后端挂了'))
    const wrapper = await render(true, { current: ASSET.ref })

    expect(document.body.textContent).toContain('后端挂了')
    expect(document.body.textContent).not.toContain('暂无素材')
    expect(buttonByText('选用').hasAttribute('disabled')).toBe(true)

    await click(buttonByText('重试'))

    expect(api.listAssets).toHaveBeenCalledTimes(2)
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 0,
      q: '',
    })
    expect(document.body.textContent).not.toContain('后端挂了')
    expect(query('.dt-assets__item').getAttribute('aria-current')).toBe('true')
    await click(buttonByText('选用'))
    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(ASSET.ref)
  })

  /** 验证无数据时展示空态提示。 */
  it('没有素材时给的是「去传一个」而不是空列表', async () => {
    api.listAssets.mockResolvedValue([])
    await render()

    expect(document.body.textContent).toContain('暂无素材')
  })

  /** 验证弹窗展示来自类型目录的大小上限。 */
  it('上限随类型目录一起显示，界面不自己写一份', async () => {
    await render()

    expect(document.body.textContent).toContain('1 MB')
  })
})

/** 删除入口限制契约。 */
describe('删除', () => {
  /** 验证即使具备管理权限也不在挑选器内展示删除入口。 */
  it('持管理权限也不在挑选器里摆删除：手一滑删掉的是所有大屏共用的那份字节', async () => {
    await render()

    expect(
      document.body.querySelector(`[aria-label="删除 ${ASSET.name}"]`),
    ).toBeNull()
    expect(api.deleteAsset).not.toHaveBeenCalled()
  })
})

/** 预选与快捷选用契约。 */
describe('预选与快捷选用', () => {
  /** 验证打开时自动预选当前引用并支持直接确认。 */
  it('打开时预选当前引用，直接点「选用」就是原样', async () => {
    const wrapper = await render(true, { current: ASSET.ref })

    expect(query('.dt-assets__item').getAttribute('aria-current')).toBe('true')
    await click(buttonByText('选用'))
    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(ASSET.ref)
  })

  /** 验证当前引用不存在时不选中任何素材。 */
  it('当前引用不在列表里时什么也不选', async () => {
    await render(true, { current: 'asset:gone' })

    expect(buttonByText('选用').hasAttribute('disabled')).toBe(true)
  })

  /** 验证双击素材项直接确认选用并关闭弹窗。 */
  it('双击一条直接选用并关窗', async () => {
    const wrapper = await render()

    query('.dt-assets__item').dispatchEvent(
      new MouseEvent('dblclick', { bubbles: true }),
    )
    await flushPromises()

    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(ASSET.ref)
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })
})

/** 缩略图展示契约。 */
describe('缩略图', () => {
  /** 验证图片素材显示缩略图。 */
  it('图片给缩略图，模型不开 WebGL 只给占位', async () => {
    api.listAssets.mockResolvedValue([
      { ...ASSET, kind: 'image', name: '底图.png', contentType: 'image/png' },
    ])
    await render(true, { kind: 'image' })

    const thumb = query('.dt-assets__thumb img')
    expect(thumb.getAttribute('src')).toContain(ID)
  })

  /** 验证模型素材不渲染图片缩略图。 */
  it('模型行没有图片缩略图', async () => {
    await render()

    expect(document.body.querySelector('.dt-assets__thumb img')).toBeNull()
  })
})

/** 翻页加载、上传失败提示、搜索与权限契约。 */
describe('翻页与搜索', () => {
  /**
   * 构造指定数量的模拟素材分页数据。
   * @param count 素材条数
   * @param prefix 素材名称与标识前缀
   */
  function page(count: number, prefix = 'a') {
    return Array.from({ length: count }, (_unused, at) => ({
      ...ASSET,
      id: `${prefix}${at}`,
      ref: `asset:${prefix}${at}`,
      name: `${prefix}${at}.glb`,
    }))
  }

  /** 验证满页时展示加载更多并支持追加下一页。 */
  it('取满一页给「加载更多」，点了接着取，最旧的那几条也挑得到', async () => {
    api.listAssets
      .mockResolvedValueOnce(page(50))
      .mockResolvedValueOnce(page(3, 'old'))
    await render()

    await click(buttonByText('加载更多'))

    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 50,
      q: '',
    })
    expect(document.body.textContent).toContain('old2.glb')
  })

  /** 验证翻页失败时保留已选状态且重试只重取该页。 */
  it('下一页失败时保留已选行，重试只补读同一页', async () => {
    api.listAssets
      .mockResolvedValueOnce(page(50))
      .mockRejectedValueOnce(new Error('下一页取不到'))
      .mockResolvedValueOnce(page(1, 'old'))
    await render()
    await click(query('.dt-assets__item'))
    await click(buttonByText('加载更多'))

    expect(document.body.textContent).toContain('下一页取不到')
    expect(query('.dt-assets__item').getAttribute('aria-current')).toBe('true')
    await click(buttonByText('重试'))

    expect(api.listAssets).toHaveBeenCalledTimes(3)
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 50,
      q: '',
    })
    expect(document.body.textContent).toContain('old0.glb')
    expect(document.body.textContent).not.toContain('下一页取不到')
    expect(query('.dt-assets__item').getAttribute('aria-current')).toBe('true')
  })

  /** 验证上传失败独立提示且不影响已加载素材选用。 */
  it('上传失败单独提示，已读素材仍可选用', async () => {
    api.uploadAsset.mockRejectedValueOnce(new Error('上传连接中断'))
    const wrapper = await render(true, { current: ASSET.ref })
    const input = query('input[type="file"]')
    Object.defineProperty(input, 'files', {
      value: [new File(['x'], '新机组.glb', { type: 'model/gltf-binary' })],
    })
    input.dispatchEvent(new Event('change'))
    await flushPromises()

    expect(document.body.textContent).toContain('上传连接中断')
    expect(document.body.textContent).not.toContain('加载失败')
    await click(buttonByText('选用'))
    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(ASSET.ref)
  })

  /** 验证搜索框输入按防抖延迟触发列表查询。 */
  it('按名字搜，防抖到点才发', async () => {
    vi.useFakeTimers()
    await render()
    const box = query('input[type="search"]')
    if (!(box instanceof HTMLInputElement)) throw new Error('搜索框不是 input')
    box.value = '泵'
    box.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(400)
    vi.useRealTimers()
    await flushPromises()

    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 0,
      q: '泵',
    })
  })

  /** 验证重新打开弹窗时重置上次搜索关键词。 */
  it('关了再开，上一次的关键词不再悄悄筛着列表', async () => {
    vi.useFakeTimers()
    const wrapper = await render()
    const box = query('input[type="search"]')
    if (!(box instanceof HTMLInputElement)) throw new Error('搜索框不是 input')
    box.value = '泵'
    box.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(400)
    vi.useRealTimers()
    await flushPromises()

    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 0,
      q: '',
    })
  })

  /** 验证只读权限用户不显示上传与删除入口。 */
  it('只读账号没有上传与删除入口', async () => {
    grant(['asset:view'])
    await render()

    expect(document.body.textContent).not.toContain('上传素材')
    expect(
      document.body.querySelector(`[aria-label="删除 ${ASSET.name}"]`),
    ).toBeNull()
  })
})
