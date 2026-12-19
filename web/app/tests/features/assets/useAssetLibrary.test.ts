/**
 * @fileoverview 契约：素材库的三条防护——列表加载防竞态、上传可中止、
 * 改名只换那一行。
 * ⚠ 都是「不报错的错」：竞态输了只表现为「点了图标却出模型」；中止漏了只表现为
 * 关掉弹窗之后还在偷偷传，传完往一个已经没人看的界面写状态；改名后重拉整页则会
 * 把「加载更多」取回来的后几页悄悄丢掉。
 */
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'

import type { Asset, AssetKindSpec, AssetUploadOptions } from '@/api/assets'
import { BizError, TransportError } from '@/api/client'
import {
  useAssetLibrary,
  type AssetLibrary,
} from '@/features/assets/useAssetLibrary'

const api = vi.hoisted(() => ({
  listAssets: vi.fn(),
  listAssetKinds: vi.fn(),
  uploadAsset: vi.fn(),
  deleteAsset: vi.fn(),
  renameAsset: vi.fn(),
}))

vi.mock('@/api/assets', () => api)

const KINDS: AssetKindSpec[] = [
  {
    kind: 'model',
    label: '三维模型',
    contentTypes: ['model/gltf-binary'],
    maxBytes: 1024,
  },
]

function asset(id: string, name = id): Asset {
  return {
    id,
    ref: `asset:${id}`,
    kind: 'model',
    name,
    contentType: 'model/gltf-binary',
    sizeBytes: 10,
    checksum: 'x',
    createdAt: '2026-08-15T00:00:00.000Z',
    createdBy: 'me',
    variants: [],
  }
}

/** 一个能手动决定何时完成的 promise。 */
function deferred<T>() {
  let settle: (value: T) => void = () => undefined
  const promise = new Promise<T>((resolve) => {
    settle = resolve
  })
  return { promise, settle }
}

function mountLibrary(): { library: AssetLibrary; unmount: () => void } {
  const captured: AssetLibrary[] = []
  const Host = defineComponent({
    setup() {
      captured.push(useAssetLibrary())
      return () => h('div')
    },
  })
  const wrapper = mount(Host)
  const library = captured[0]
  if (library === undefined) throw new Error('组合式函数没跑起来')
  return { library, unmount: () => wrapper.unmount() }
}

beforeEach(() => {
  vi.resetAllMocks()
  api.listAssetKinds.mockResolvedValue(KINDS)
  api.listAssets.mockResolvedValue([])
})

describe('列表加载防竞态', () => {
  it('慢的那次后返回时整个丢弃', async () => {
    const slow = deferred<Asset[]>()
    const fast = deferred<Asset[]>()
    api.listAssets
      .mockReturnValueOnce(slow.promise)
      .mockReturnValueOnce(fast.promise)
    const { library } = mountLibrary()

    const first = library.reload('model')
    await flushPromises()
    const second = library.reload('icon')
    fast.settle([asset('new')])
    await second
    slow.settle([asset('old')])
    await first

    expect(library.assets.value.map((item) => item.id)).toEqual(['new'])
  })

  it('慢的那次失败也不许把新一次的列表清成错误态', async () => {
    const slow = deferred<Asset[]>()
    api.listAssets.mockReturnValueOnce(slow.promise)
    const { library } = mountLibrary()
    const first = library.reload('model')
    await flushPromises()
    api.listAssets.mockResolvedValue([asset('new')])
    await library.reload('icon')
    slow.settle(Promise.reject(new Error('慢的那次炸了')) as never)
    await first.catch(() => undefined)

    expect(library.error.value).toBe('')
    expect(library.assets.value.map((item) => item.id)).toEqual(['new'])
  })

  it('第一次的类型目录慢到时，只按当前地址的筛选取列表', async () => {
    const slow = deferred<AssetKindSpec[]>()
    api.listAssetKinds.mockReturnValueOnce(slow.promise)
    const { library, unmount } = mountLibrary()
    try {
      const first = library.reload('image', '旧')
      await library.reload('model', '新')
      slow.settle(KINDS)
      await first

      expect(api.listAssets).toHaveBeenCalledTimes(1)
      expect(api.listAssets).toHaveBeenCalledWith('model', {
        limit: 50,
        offset: 0,
        q: '新',
      })
    } finally {
      unmount()
    }
  })
})

describe('类型目录', () => {
  it('只取一次：它是代码里的常量表', async () => {
    const { library } = mountLibrary()
    await library.reload('model')
    await library.reload('model')

    expect(api.listAssetKinds).toHaveBeenCalledTimes(1)
  })

  it('当前类型的登记信息跟着切', async () => {
    const { library } = mountLibrary()
    await library.reload('model')
    expect(library.spec.value?.kind).toBe('model')

    await library.reload('icon')
    expect(library.spec.value).toBeNull()
  })
})

describe('上传', () => {
  const file = new File(['x'], 'a.glb', { type: 'model/gltf-binary' })
  const other = new File(['y'], 'b.glb', { type: 'model/gltf-binary' })

  it('传完把新素材放在最前，不重拉列表', async () => {
    api.listAssets.mockResolvedValue([asset('old')])
    api.uploadAsset.mockResolvedValue(asset('fresh'))
    const { library } = mountLibrary()
    await library.reload('model')

    await library.upload('model', [file])

    expect(library.assets.value.map((item) => item.id)).toEqual([
      'fresh',
      'old',
    ])
    expect(api.listAssets).toHaveBeenCalledTimes(1)
  })

  it('一批文件一个接一个传，不并发', async () => {
    const order: string[] = []
    api.uploadAsset.mockImplementation(async (_kind: string, one: File) => {
      order.push(`start:${one.name}`)
      await Promise.resolve()
      order.push(`end:${one.name}`)
      return asset(one.name)
    })
    const { library } = mountLibrary()
    await library.reload('model')

    await library.upload('model', [file, other])

    // ⚠ 串行不是洁癖：并发传几个几百 MB 的模型会把上行带宽分光，
    // 表现是每条进度都在爬而没有一条传得完
    expect(order).toEqual([
      'start:a.glb',
      'end:a.glb',
      'start:b.glb',
      'end:b.glb',
    ])
  })

  it('一条失败不拖垮整队，其余照传且失败那条留下原因', async () => {
    api.uploadAsset.mockImplementation((_kind: string, one: File) =>
      one.name === 'a.glb'
        ? Promise.reject(new Error('太大了'))
        : Promise.resolve(asset('b')),
    )
    const { library } = mountLibrary()
    await library.reload('model')

    const saved = await library.upload('model', [file, other])

    expect(saved.map((item) => item.id)).toEqual(['b'])
    const failed = library.uploads.value.find((job) => job.status === 'failed')
    expect(failed?.error).toBe('太大了')
  })

  it('字节已传后显示校验，确认期间取消不会丢失确认结果', async () => {
    const pending = deferred<Asset>()
    api.uploadAsset.mockImplementation(
      (_kind: string, _file: File, options: AssetUploadOptions) => {
        options.onConfirming?.()
        return pending.promise
      },
    )
    const { library, unmount } = mountLibrary()
    await library.reload('model')
    const running = library.upload('model', [file])

    expect(library.uploads.value[0]?.status).toBe('confirming')
    expect(library.isUploading.value).toBe(true)
    library.cancelUploads()
    pending.settle(asset('confirmed'))

    expect((await running).map((item) => item.id)).toEqual(['confirmed'])
    expect(library.uploads.value[0]?.status).toBe('done')
    unmount()
  })

  it('取消保留已确认的结果并标记上传中与排队的文件', async () => {
    const waiting = deferred<Asset>()
    api.uploadAsset
      .mockResolvedValueOnce(asset('confirmed'))
      .mockImplementationOnce(
        (_kind: string, _file: File, options: AssetUploadOptions) =>
          waiting.promise.then((value) => {
            if (options.signal?.aborted === true) throw new Error('aborted')
            return value
          }),
      )
    const { library, unmount } = mountLibrary()
    await library.reload('model')
    const running = library.upload('model', [file, other, file])
    await flushPromises()

    library.cancelUploads()
    waiting.settle(asset('not-saved'))

    expect((await running).map((item) => item.id)).toEqual(['confirmed'])
    expect(library.uploads.value.map((job) => job.status)).toEqual([
      'done',
      'cancelled',
      'cancelled',
    ])
    expect(api.uploadAsset).toHaveBeenCalledTimes(2)
    unmount()
  })

  it.each([
    ['请求超时', new TransportError(0, '请求超时'), '入库结果待确认'],
    ['成功响应损坏', new TransportError(200, '响应格式异常'), '入库结果待确认'],
    ['网关超时', new TransportError(504, '网关超时'), '入库结果待确认'],
    [
      '服务端返回错误信封',
      new BizError(50000, '服务暂时不可用，请稍后重试', 500, 'trace'),
      '入库结果待确认',
    ],
    [
      '网关拒绝',
      new TransportError(403, '没有权限执行该操作'),
      '没有权限执行该操作',
    ],
    ['网关限流', new TransportError(429, '请求过于频繁'), '请求过于频繁'],
    [
      '素材内容校验不通过',
      new BizError(40001, '文件内容与声明不符', 422, 'trace'),
      '文件内容与声明不符',
    ],
  ])('确认入库遇到%s时给出对应提示', async (_case, error, message) => {
    api.uploadAsset.mockImplementation(
      (_kind: string, _file: File, options: AssetUploadOptions) => {
        options.onConfirming?.()
        return Promise.reject(error)
      },
    )
    const { library, unmount } = mountLibrary()

    await library.upload('model', [file])

    expect(library.uploads.value[0]?.error).toContain(message)
    expect(api.uploadAsset).toHaveBeenCalledTimes(1)
    unmount()
  })

  it('中止之后既不写状态也不报错', async () => {
    const pending = deferred<Asset>()
    api.uploadAsset.mockImplementation(
      (
        _kind: string,
        _file: File,
        options: { signal: AbortSignal },
      ): Promise<Asset> =>
        pending.promise.then((value) => {
          if (options.signal.aborted) throw new Error('aborted')
          return value
        }),
    )
    const { library } = mountLibrary()
    const running = library.upload('model', [file])
    library.abort()
    pending.settle(asset('never'))

    expect(await running).toEqual([])
    expect(library.assets.value).toEqual([])
    expect(library.error.value).toBe('')
    // 中止是用户自己按的，队列整个清掉而不是留一行红字
    expect(library.uploads.value).toEqual([])
  })

  it('卸载即中止：不许往一个已经没人看的界面写状态', async () => {
    const pending = deferred<Asset>()
    api.uploadAsset.mockReturnValue(pending.promise)
    const { library, unmount } = mountLibrary()
    const running = library.upload('model', [file])
    unmount()
    pending.settle(asset('late'))
    await running

    expect(library.isUploading.value).toBe(false)
  })

  it('传到别的类型上时不插进当前这一页', async () => {
    api.listAssets.mockResolvedValue([asset('old')])
    api.uploadAsset.mockResolvedValue({ ...asset('pic'), kind: 'image' })
    const { library } = mountLibrary()
    await library.reload('model')

    await library.upload('image', [file])

    // 插进去的话，这一行会在「三维模型」页里一直显示到下次刷新
    expect(library.assets.value.map((item) => item.id)).toEqual(['old'])
  })
})

describe('删除', () => {
  it('删成功即从列表里去掉', async () => {
    api.listAssets.mockResolvedValue([asset('a'), asset('b')])
    api.deleteAsset.mockResolvedValue(undefined)
    const { library } = mountLibrary()
    await library.reload('model')

    await library.remove('a')

    expect(library.assets.value.map((item) => item.id)).toEqual(['b'])
  })

  it('删掉一条后接着往下取，偏移少一格，不跳过服务端前移上来的那条', async () => {
    api.listAssets.mockResolvedValue(
      Array.from({ length: 50 }, (_unused, index) => asset(`a${index}`)),
    )
    api.deleteAsset.mockResolvedValue(undefined)
    const { library } = mountLibrary()
    await library.reload('model')

    await library.remove('a3')
    await library.loadMore()

    expect(api.listAssets).toHaveBeenLastCalledWith(
      'model',
      expect.objectContaining({ offset: 49 }),
    )
  })

  it('删失败时列表原样留着，只报错', async () => {
    api.listAssets.mockResolvedValue([asset('a')])
    api.deleteAsset.mockRejectedValue(new Error('删不掉'))
    const { library } = mountLibrary()
    await library.reload('model')

    await library.remove('a')

    expect(library.assets.value.map((item) => item.id)).toEqual(['a'])
    expect(library.error.value).toBe('删不掉')
  })
})

describe('改名', () => {
  it('只换那一行，不重拉整页', async () => {
    api.listAssets.mockResolvedValue([asset('a', '旧名'), asset('b')])
    api.renameAsset.mockResolvedValue(asset('a', '新名'))
    const { library } = mountLibrary()
    await library.reload('model')

    expect(await library.rename('a', '新名')).toBe(true)

    expect(library.assets.value.map((item) => item.name)).toEqual(['新名', 'b'])
    // 重拉会把「加载更多」取回来的后几页一起丢掉
    expect(api.listAssets).toHaveBeenCalledTimes(1)
  })

  it('失败时列表原样留着，只报错', async () => {
    api.listAssets.mockResolvedValue([asset('a', '旧名')])
    api.renameAsset.mockRejectedValue(new Error('名字重了'))
    const { library } = mountLibrary()
    await library.reload('model')

    expect(await library.rename('a', '新名')).toBe(false)

    expect(library.assets.value.map((item) => item.name)).toEqual(['旧名'])
    expect(library.error.value).toBe('名字重了')
  })
})

describe('搜索', () => {
  it('换关键词从第一页重来，并把它带给服务端', async () => {
    api.listAssets.mockResolvedValue([asset('a')])
    const { library } = mountLibrary()
    await library.reload('model')

    await library.search('  机组  ')

    // 前后空白在这里收掉：`" "` 与「没搜」是同一个意思
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 0,
      q: '机组',
    })
    expect(library.keyword.value).toBe('机组')
  })

  it('接着往下取时仍然带着关键词', async () => {
    api.listAssets.mockResolvedValue(
      Array.from({ length: 50 }, (_unused, index) => asset(`a${index}`)),
    )
    const { library } = mountLibrary()
    await library.reload('model')
    await library.search('泵')

    await library.loadMore()

    // ⚠ 丢了关键词的话，第二页会是「全部素材」的第 51～100 条，与第一页毫无关系
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 50,
      offset: 50,
      q: '泵',
    })
  })
})

describe('分页模式（paginationMode: page）', () => {
  function mountPagedLibrary(pageSize = 20): {
    library: AssetLibrary
    unmount: () => void
  } {
    const captured: AssetLibrary[] = []
    const Host = defineComponent({
      setup() {
        captured.push(useAssetLibrary({ paginationMode: 'page', pageSize }))
        return () => h('div')
      },
    })
    const wrapper = mount(Host)
    const library = captured[0]
    if (library === undefined) throw new Error('组合式函数没跑起来')
    return { library, unmount: () => wrapper.unmount() }
  }

  it('通过 limit = size + 1 精确判断下一页并截断为当前页条数', async () => {
    api.listAssets.mockResolvedValueOnce(
      Array.from({ length: 20 }, (_unused, idx) => asset(`exact-${idx}`)),
    )
    const { library, unmount } = mountPagedLibrary(20)
    await library.reload('model')
    expect(api.listAssets).toHaveBeenCalledWith('model', {
      limit: 21,
      offset: 0,
      q: '',
    })
    expect(library.assets.value).toHaveLength(20)
    expect(library.hasMore.value).toBe(false)

    api.listAssets.mockResolvedValueOnce(
      Array.from({ length: 21 }, (_unused, idx) => asset(`more-${idx}`)),
    )
    await library.reload('model')
    expect(library.assets.value).toHaveLength(20)
    expect(library.hasMore.value).toBe(true)
    unmount()
  })

  it('支持翻页、切换每页条数以及删空末页后自动退回上一页', async () => {
    api.listAssets.mockResolvedValueOnce(
      Array.from({ length: 11 }, (_unused, idx) => asset(`p1-${idx}`)),
    )
    const { library, unmount } = mountPagedLibrary(10)
    await library.reload('model')

    api.listAssets.mockResolvedValueOnce([asset('p2-only')])
    await library.goToPage(2)
    expect(library.page.value).toBe(2)
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 11,
      offset: 10,
      q: '',
    })

    // 删掉第 2 页最后一条，自动退回第 1 页
    api.deleteAsset.mockResolvedValueOnce(undefined)
    api.listAssets.mockResolvedValueOnce([asset('p1-0')])
    await library.remove('p2-only')
    expect(library.page.value).toBe(1)
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 11,
      offset: 0,
      q: '',
    })

    // 修改每页条数并回到第 1 页
    api.listAssets.mockResolvedValueOnce([asset('p1-0')])
    await library.setSize(50)
    expect(library.size.value).toBe(50)
    expect(library.page.value).toBe(1)
    expect(api.listAssets).toHaveBeenLastCalledWith('model', {
      limit: 51,
      offset: 0,
      q: '',
    })

    // 按类型重拉时可同步切换每页条数并重置页码
    api.listAssets.mockResolvedValueOnce([asset('icon-0')])
    await library.reload('icon', '', 60)
    expect(library.size.value).toBe(60)
    expect(library.page.value).toBe(1)
    expect(api.listAssets).toHaveBeenLastCalledWith('icon', {
      limit: 61,
      offset: 0,
      q: '',
    })
    unmount()
  })
})
