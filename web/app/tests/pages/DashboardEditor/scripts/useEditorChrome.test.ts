/**
 * @fileoverview 大屏编辑器 chrome 接线：吸附/栅格同步、标量字段落笔与卡片/联动配置清理。
 */
import { mount } from '@vue/test-utils'
import { defineComponent, h, inject, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import type { DashboardPayload } from '@dt/contracts'

import {
  EDITOR_CANVAS_CARD_KEY,
  EDITOR_PROJECT_ID_KEY,
} from '@/features/dashboard/editorContext'
import type { EditorMeta } from '@/pages/DashboardEditor/scripts/useEditorMeta'
import { useEditorChrome } from '@/pages/DashboardEditor/scripts/useEditorChrome'

/**
 * 构造测试用大屏载荷。
 *
 * @param overrides 需要覆盖的大屏字段。
 */
function makeDashboard(
  overrides: Partial<DashboardPayload> = {},
): DashboardPayload {
  return {
    id: 'dash-1',
    projectId: 'proj-1',
    name: '总览',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    schemaVersion: 2,
    rowVersion: 1,
    isPublic: false,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    chromeJson: {
      editor: { snap: { enabled: false }, grid: { cols: 32, rows: 40 } },
      card: { borderRadius: 8 },
    },
    themeJson: {},
    nodes: [],
    ...overrides,
  }
}

/** 验证 useEditorChrome 对画布外观配置与元数据的同步及回写行为。 */
describe('useEditorChrome', () => {
  /** 验证大屏切换、字段写入、配置清理及置空回退默认值行为。 */
  it('随大屏 id 同步吸附与栅格，并将字段、卡片与联动写回元数据草稿', async () => {
    const dashboard = ref<DashboardPayload | null>(makeDashboard())
    const draft = ref<DashboardPayload | null>(makeDashboard())
    const setField = vi.fn()
    const setChromeSection = vi.fn()
    const meta = {
      draft,
      setField,
      setChromeSection,
    } as unknown as EditorMeta

    let chrome: ReturnType<typeof useEditorChrome> | null = null
    let providedProject: unknown = null
    let providedCard: unknown = null

    const Child = defineComponent({
      /** 读取注入的项目标识与卡片配置。 */
      setup() {
        providedProject = inject(EDITOR_PROJECT_ID_KEY)
        providedCard = inject(EDITOR_CANVAS_CARD_KEY)
        return () => null
      },
    })
    const Host = defineComponent({
      /** 初始化编辑器 chrome 上下文并渲染子节点。 */
      setup() {
        chrome = useEditorChrome(dashboard, meta)
        return () => h(Child)
      },
    })
    mount(Host)
    if (chrome === null) throw new Error('expected chrome')
    const api = chrome as ReturnType<typeof useEditorChrome>

    expect(api.snap.value.enabled).toBe(false)
    expect(api.grid.value.cols).toBe(32)
    expect(api.card.value).toEqual({ borderRadius: 8 })
    expect(api.rules.value).toEqual([])
    expect((providedProject as { value: unknown }).value).toBe('proj-1')
    expect((providedCard as { value: unknown }).value).toEqual({
      borderRadius: 8,
    })

    api.setSnap({ enabled: true })
    api.setGrid({ cols: 48 })
    expect(setChromeSection).toHaveBeenCalledWith(
      'editor',
      expect.objectContaining({
        snap: expect.objectContaining({ enabled: true }),
        grid: expect.objectContaining({ cols: 48 }),
      }),
    )

    api.setField('name', '新大屏')
    api.setField('name', 123)
    api.setField('description', '说明')
    api.setField('description', null)
    api.setField('designWidth', 2560)
    api.setField('designHeight', 'ignore')
    expect(setField).toHaveBeenCalledWith('name', '新大屏')
    expect(setField).toHaveBeenCalledWith('description', '说明')
    expect(setField).toHaveBeenCalledWith('description', null)
    expect(setField).toHaveBeenCalledWith('designWidth', 2560)

    api.setCard({})
    expect(setChromeSection).toHaveBeenCalledWith('card', undefined)
    api.setCard({ digitFont: 'mono' })
    expect(setChromeSection).toHaveBeenCalledWith('card', { digitFont: 'mono' })

    api.setInteractions([])
    expect(setChromeSection).toHaveBeenCalledWith('interactions', undefined)

    draft.value = null
    dashboard.value = null
    await Promise.resolve()
    expect(api.rules.value).toEqual([])
    expect(api.card.value).toEqual({})
  })
})
