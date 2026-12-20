/**
 * @fileoverview 编辑器本地草稿的读写往返、版本与形状校验清理及存储异常容错测试。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DashboardNodePayload } from '@dt/contracts'

import {
  clearDraft,
  readDraft,
  writeDraft,
} from '@/pages/DashboardEditor/scripts/editorDraft'
import type { EditorMetaDraft } from '@/pages/DashboardEditor/scripts/useEditorMeta'

const KEY = 'dt.editor.draft.db1' // 草稿存储键名

/**
 * 构造测试用节点载荷。
 *
 * @param id 节点标识。
 */
function node(id: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'db1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/**
 * 构造测试用元数据草稿。
 *
 * @param over 需要覆盖的元数据字段。
 */
function meta(over: Partial<EditorMetaDraft> = {}): EditorMetaDraft {
  return {
    name: '一号大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: { editor: { snap: { mode: 'px' } } },
    ...over,
  }
}

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

/** 验证草稿写入、读取与清除的往返行为。 */
describe('写读往返', () => {
  /** 验证主题覆盖与未知主题字段随草稿完整保留。 */
  it('主题覆盖和未知主题字段随本地草稿原样读回', () => {
    const themeJson = { __base: 'light', custom: { accent: 'kept' } }
    writeDraft('db1', 'v-2026', [], meta({ themeJson }))

    expect(readDraft('db1', 'v-2026')?.meta?.themeJson).toEqual(themeJson)
  })

  /** 验证缺少主题字段的旧版草稿仍可兼容读取。 */
  it('旧 v2 草稿缺少主题字段仍可读回，不丢布局和其它元数据', () => {
    const { themeJson, ...legacyMeta } = meta()
    expect(themeJson).toEqual({})
    localStorage.setItem(
      KEY,
      JSON.stringify({
        version: 2,
        basedOnUpdatedAt: 'v-2026',
        nodes: [node('a')],
        meta: legacyMeta,
      }),
    )

    const draft = readDraft('db1', 'v-2026')
    expect(draft?.nodes.map((item) => item.id)).toEqual(['a'])
    expect(draft?.meta).toEqual(legacyMeta)
  })

  /** 验证草稿版本号、基版本、节点与元数据均可原样读回。 */
  it('v2 草稿带版本号、基版本、节点与元数据，原样读回', () => {
    writeDraft('db1', 'v-2026', [node('a')], meta())

    const draft = readDraft('db1', 'v-2026')

    expect(draft?.version).toBe(2)
    expect(draft?.basedOnUpdatedAt).toBe('v-2026')
    expect(draft?.nodes.map((item) => item.id)).toEqual(['a'])
    expect(draft?.meta).toEqual(meta())
  })

  /** 验证元数据为空的草稿可以正常读写。 */
  it('元数据还没加载出来时草稿的 meta 为 null，读回也认', () => {
    writeDraft('db1', 'v-2026', [node('a')], null)

    expect(readDraft('db1', 'v-2026')?.meta).toBeNull()
  })

  /** 验证不存在草稿时读取返回 null。 */
  it('没写过草稿时读到 null', () => {
    expect(readDraft('db1', 'v-2026')).toBeNull()
  })

  /** 验证清除草稿后读取返回 null。 */
  it('clearDraft 之后读不到', () => {
    writeDraft('db1', 'v-2026', [node('a')], null)
    clearDraft('db1')

    expect(readDraft('db1', 'v-2026')).toBeNull()
  })
})

/** 验证无效、过期或损坏草稿被拒绝读取并清理的行为。 */
describe('失效即清', () => {
  /** 验证非法主题字段类型的草稿被拒绝并清除。 */
  it.each([null, [], 'light'])(
    'themeJson 为 %j 时不是主题袋，拒绝损坏草稿',
    (themeJson) => {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          version: 2,
          basedOnUpdatedAt: 'v-2026',
          nodes: [],
          meta: { ...meta(), themeJson },
        }),
      )

      expect(readDraft('db1', 'v-2026')).toBeNull()
      expect(localStorage.getItem(KEY)).toBeNull()
    },
  )

  /** 验证缺少版本号的旧草稿被拒绝并清除。 */
  it('旧版无版本号的草稿（丢元数据轴的那一代）不认并清掉', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({ basedOnUpdatedAt: 'v-2026', nodes: [node('a')] }),
    )

    expect(readDraft('db1', 'v-2026')).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  /** 验证版本号不匹配的草稿被拒绝并清除。 */
  it('版本号不是当前版的不认', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        version: 1,
        basedOnUpdatedAt: 'v-2026',
        nodes: [],
        meta: null,
      }),
    )

    expect(readDraft('db1', 'v-2026')).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  /** 验证基版本已过期的草稿被丢弃并清除。 */
  it('服务端 updatedAt 已推进（别处保存过）的草稿静默丢弃', () => {
    writeDraft('db1', 'v-old', [node('a')], meta())

    expect(readDraft('db1', 'v-new')).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })

  /** 验证元数据字段类型异常的草稿被拒绝读取。 */
  it('meta 形状不对（designWidth 不是数字）的不认', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        version: 2,
        basedOnUpdatedAt: 'v-2026',
        nodes: [],
        meta: meta({ designWidth: '1920' as unknown as number }),
      }),
    )

    expect(readDraft('db1', 'v-2026')).toBeNull()
  })

  /** 验证 chromeJson 非对象类型的草稿被拒绝读取。 */
  it('chromeJson 不是对象袋（数组/缺失）的不认', () => {
    for (const chromeJson of [null, [1]]) {
      localStorage.setItem(
        KEY,
        JSON.stringify({
          version: 2,
          basedOnUpdatedAt: 'v-2026',
          nodes: [],
          meta: { ...meta(), chromeJson },
        }),
      )
      expect(readDraft('db1', 'v-2026')).toBeNull()
    }
  })

  /** 验证节点集合非数组的草稿被拒绝读取。 */
  it('nodes 不是数组的不认', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify({
        version: 2,
        basedOnUpdatedAt: 'v-2026',
        nodes: {},
        meta: null,
      }),
    )

    expect(readDraft('db1', 'v-2026')).toBeNull()
  })

  /** 验证损坏的 JSON 条目读取返回 null 并被清理。 */
  it('存储里是坏 JSON 时读到 null 且把损坏条目清掉，不留着每次进屏重复失败', () => {
    localStorage.setItem(KEY, '{oops')

    expect(readDraft('db1', 'v-2026')).toBeNull()
    expect(localStorage.getItem(KEY)).toBeNull()
  })
})

/** 验证本地存储不可用时的静默降级行为。 */
describe('存储不可用', () => {
  /** 验证写入异常时不向外抛出错误。 */
  it('写入抛出（无痕/配额满）时静默放弃，不打断编辑', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota')
    })

    expect(() => writeDraft('db1', 'v-2026', [node('a')], null)).not.toThrow()
  })

  /** 验证清除异常时不向外抛出错误。 */
  it('清除抛出时同样静默', () => {
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('denied')
    })

    expect(() => clearDraft('db1')).not.toThrow()
  })
})
