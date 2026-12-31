/** @fileoverview 验证素材直传的表单字段顺序、上传进度回传、错误处理与取消行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { putAssetBytes } from '@/api/assets'
import type { UploadTicket } from '@/api/assets'

// 测试用直传凭证
const TICKET: UploadTicket = {
  assetId: 'a1',
  url: '/oss/',
  fields: { key: 'staging/model/a1', policy: 'p', signature: 's' },
  expiresSeconds: 900,
}

const FILE = new File(['glTF-ish'], 'a.glb', { type: 'model/gltf-binary' }) // 测试用上传文件

/** 上传事件监听器函数类型。 */
interface Listener {
  (event: { loaded: number; total: number; lengthComputable: boolean }): void
}

/** 用于模拟直传请求的替代对象。 */
class FakeXhr {
  static last: FakeXhr | null = null

  status = 200
  aborted = false
  sent: FormData | null = null
  opened: [string, string] | null = null
  readonly upload = { addEventListener: this.on.bind(this, 'upload:progress') }
  private readonly handlers = new Map<string, Listener[]>()

  /** 创建模拟请求实例并记录为最近一次实例。 */
  constructor() {
    FakeXhr.last = this
  }

  /**
   * 按事件前缀与名称注册监听器。
   * @param prefix 事件来源前缀
   * @param name 事件名称
   * @param fn 事件监听回调
   */
  private on(prefix: string, name: string, fn: Listener): void {
    const key = prefix.includes(':') ? prefix : `${prefix}:${name}`
    const list = this.handlers.get(key) ?? []
    list.push(fn)
    this.handlers.set(key, list)
  }

  /**
   * 注册请求自身的事件监听器。
   * @param name 事件名称
   * @param fn 事件监听回调
   */
  addEventListener(name: string, fn: Listener): void {
    this.on('self', name, fn)
  }

  /** 移除事件监听器占位实现。 */
  removeEventListener(): void {}

  /**
   * 记录请求方法与目标地址。
   * @param method HTTP 请求方法
   * @param url 目标地址
   */
  open(method: string, url: string): void {
    this.opened = [method, url]
  }

  /**
   * 记录提交的表单数据。
   * @param body 上传表单载荷
   */
  send(body: FormData): void {
    this.sent = body
  }

  /** 标记请求已中止并派发中止事件。 */
  abort(): void {
    this.aborted = true
    this.fire('self:abort')
  }

  /**
   * 触发指定键对应的已注册监听器。
   * @param key 事件键名
   * @param event 模拟进度事件数据
   */
  fire(
    key: string,
    event: { loaded: number; total: number; lengthComputable: boolean } = {
      loaded: 0,
      total: 0,
      lengthComputable: false,
    },
  ): void {
    for (const fn of this.handlers.get(key) ?? []) fn(event)
  }
}

beforeEach(() => {
  FakeXhr.last = null
  vi.stubGlobal('XMLHttpRequest', FakeXhr)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** 获取最近一次创建的模拟请求实例。 */
function xhr(): FakeXhr {
  const found = FakeXhr.last
  if (found === null) throw new Error('没有发出请求')
  return found
}

/** 素材直传行为契约。 */
describe('直传', () => {
  /** 验证凭证字段位于文件字段之前。 */
  it('文件字段排在最后，凭证字段原样在前', async () => {
    const done = putAssetBytes(TICKET, FILE)
    const keys = [...(xhr().sent?.keys() ?? [])]
    xhr().fire('self:load')
    await done

    expect(keys).toEqual(['key', 'policy', 'signature', 'file'])
  })

  /** 验证上传请求发往凭证指定地址且方法为 POST。 */
  it('POST 到凭证给的地址', async () => {
    const done = putAssetBytes(TICKET, FILE)
    xhr().fire('self:load')
    await done

    expect(xhr().opened).toEqual(['POST', '/oss/'])
  })

  /** 验证上传进度回调按已传字节更新且总长度不可计算时传零。 */
  it('进度按已传字节回传；服务端没给长度时总数是 0', async () => {
    const seen: Array<{ loaded: number; total: number }> = []
    const done = putAssetBytes(TICKET, FILE, {
      onProgress: (progress) => seen.push(progress),
    })
    xhr().fire('upload:progress', {
      loaded: 40,
      total: 100,
      lengthComputable: true,
    })
    xhr().fire('upload:progress', {
      loaded: 80,
      total: 100,
      lengthComputable: false,
    })
    xhr().fire('self:load')
    await done

    expect(seen).toEqual([
      { loaded: 40, total: 100 },
      { loaded: 80, total: 0 },
    ])
  })

  /** 验证非成功状态码会被判定为上传失败。 */
  it('非 2xx 一律当失败，不许静默当成传成了', async () => {
    const done = putAssetBytes(TICKET, FILE)
    xhr().status = 403
    xhr().fire('self:load')

    await expect(done).rejects.toThrow('上传失败')
  })

  /** 验证网络错误时报告无法连接对象存储。 */
  it('网络断了说的是连不上，而不是「上传失败」', async () => {
    const done = putAssetBytes(TICKET, FILE)
    xhr().fire('self:error')

    await expect(done).rejects.toThrow('无法连接对象存储')
  })

  /** 验证触发取消信号会中止进行中的上传请求。 */
  it('取消信号一响就中止在途请求', async () => {
    const controller = new AbortController()
    const done = putAssetBytes(TICKET, FILE, { signal: controller.signal })
    controller.abort()

    await expect(done).rejects.toThrow('上传已取消')
    expect(xhr().aborted).toBe(true)
  })

  /** 验证预先已取消时不会发起上传请求。 */
  it('信号在开传之前就已经中止的话，一个请求都不发', async () => {
    const controller = new AbortController()
    controller.abort()

    await expect(
      putAssetBytes(TICKET, FILE, { signal: controller.signal }),
    ).rejects.toThrow('上传已取消')
    expect(FakeXhr.last).toBeNull()
  })
})
