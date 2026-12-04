/**
 * @fileoverview 契约：挑选器交出的是 `asset:` 引用，不是 URL。
 * ⚠ 交 URL 的话，存进大屏配置之后部署地址一换就 404，而没有任何一处会报错。
 * 另守三条：没选中不许确认（否则写进去一个空引用），取不到时要说出原因，
 * 挑选器里不摆删除（它删的是所有大屏共用的那份字节，删素材去素材库）。
 *
 * ⚠ 弹窗 teleport 到 body，断言一律查 `document.body`——查 wrapper 的话
 * 它永远是一对空的 teleport 注释，而「找不到」看着像组件没渲染。
 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useConfirm } from '@dt/ui'

import AssetPickerDialog from '@/components/assets/AssetPickerDialog.vue'
import { useAuthStore } from '@/stores/auth'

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

const ID = '0192f0aa-0000-7000-8000-000000000001'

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

// ⚠ 必须自动卸载：宿主 teleport 到 body，上一条不卸载就直接清 body 时，
// 下一次更新会撞上已被摘掉的 teleport 容器
enableAutoUnmount(afterEach)

// ⚠ 没结的确认框是单例队列上的一条，留着它下一条用例一 ask 就被顶掉，
// 表现是那一条随机地「点了删除没反应」
afterEach(() => {
  useConfirm().resolve(false)
})

let pinia: ReturnType<typeof createPinia>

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

function query(selector: string): HTMLElement {
  const found = document.body.querySelector(selector)
  if (!(found instanceof HTMLElement)) {
    throw new Error(`body 里没有 ${selector}`)
  }
  return found
}

/** 按文案找按钮。弹窗在 body 上，只能从那里找。 */
function buttonByText(text: string): HTMLElement {
  const found = [...document.body.querySelectorAll('button')].find(
    (item) => (item.textContent ?? '').trim() === text,
  )
  if (found === undefined) throw new Error(`没有文案为「${text}」的按钮`)
  return found
}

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

describe('选用', () => {
  it('交出的是引用而不是地址', async () => {
    const wrapper = await render()
    await click(query('.dt-assets__item'))

    await click(buttonByText('选用'))

    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(`asset:${ID}`)
  })

  it('没选中时确认键是禁用的，不许写进一个空引用', async () => {
    const wrapper = await render()

    expect(buttonByText('选用').hasAttribute('disabled')).toBe(true)
    expect(wrapper.emitted('pick')).toBeUndefined()
  })

  it('选用之后把窗关上', async () => {
    const wrapper = await render()
    await click(query('.dt-assets__item'))

    await click(buttonByText('选用'))

    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })

  // 单选定位语义：选中的落 aria-current，未选中的不落属性（而不是 false 一排）
  it('选中的那条标 aria-current，未选中不落属性', async () => {
    await render()
    const item = query('.dt-assets__item')
    expect(item.getAttribute('aria-current')).toBeNull()

    await click(item)

    expect(item.getAttribute('aria-current')).toBe('true')
    expect(item.classList.contains('is-active')).toBe(true)
  })
})

describe('打开与关闭', () => {
  it('关着时不去拉列表', async () => {
    await render(false)

    expect(api.listAssets).not.toHaveBeenCalled()
  })

  it('打开时按当前类型拉第一页', async () => {
    await render()

    expect(api.listAssets).toHaveBeenCalledWith('model', {
      limit: 50,
      offset: 0,
      q: '',
    })
  })

  it('读取失败显示原因与重试，成功后预选当前引用', async () => {
    api.listAssets.mockRejectedValueOnce(new Error('后端挂了'))
    const wrapper = await render(true, { current: ASSET.ref })

    expect(document.body.textContent).toContain('后端挂了')
    expect(document.body.textContent).not.toContain('还没有素材')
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

  it('没有素材时给的是「去传一个」而不是空列表', async () => {
    api.listAssets.mockResolvedValue([])
    await render()

    expect(document.body.textContent).toContain('还没有素材')
  })

  it('上限随类型目录一起显示，界面不自己写一份', async () => {
    await render()

    expect(document.body.textContent).toContain('1 MB')
  })
})

describe('删除', () => {
  it('持管理权限也不在挑选器里摆删除：手一滑删掉的是所有大屏共用的那份字节', async () => {
    await render()

    expect(
      document.body.querySelector(`[aria-label="删除 ${ASSET.name}"]`),
    ).toBeNull()
    expect(api.deleteAsset).not.toHaveBeenCalled()
  })
})

describe('预选与快捷选用', () => {
  it('打开时预选当前引用，直接点「选用」就是原样', async () => {
    const wrapper = await render(true, { current: ASSET.ref })

    expect(query('.dt-assets__item').getAttribute('aria-current')).toBe('true')
    await click(buttonByText('选用'))
    expect(wrapper.emitted('pick')?.[0]?.[0]).toBe(ASSET.ref)
  })

  it('当前引用不在列表里时什么也不选', async () => {
    await render(true, { current: 'asset:gone' })

    expect(buttonByText('选用').hasAttribute('disabled')).toBe(true)
  })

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

describe('缩略图', () => {
  it('图片给缩略图，模型不开 WebGL 只给占位', async () => {
    api.listAssets.mockResolvedValue([
      { ...ASSET, kind: 'image', name: '底图.png', contentType: 'image/png' },
    ])
    await render(true, { kind: 'image' })

    const thumb = query('.dt-assets__thumb img')
    expect(thumb.getAttribute('src')).toContain(ID)
  })

  it('模型行没有图片缩略图', async () => {
    await render()

    expect(document.body.querySelector('.dt-assets__thumb img')).toBeNull()
  })
})

describe('翻页与搜索', () => {
  function page(count: number, prefix = 'a') {
    return Array.from({ length: count }, (_unused, at) => ({
      ...ASSET,
      id: `${prefix}${at}`,
      ref: `asset:${prefix}${at}`,
      name: `${prefix}${at}.glb`,
    }))
  }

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

  it('只读账号没有上传与删除入口', async () => {
    grant(['asset:view'])
    await render()

    expect(document.body.textContent).not.toContain('上传素材')
    expect(
      document.body.querySelector(`[aria-label="删除 ${ASSET.name}"]`),
    ).toBeNull()
  })
})
