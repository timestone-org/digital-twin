/** @fileoverview 验证编辑器画布尺寸随元数据草稿更新及设计尺寸越界钳制行为。 */
import type { DashboardPayload } from '@dt/contracts'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, shallowRef } from 'vue'

import { useEditorCanvasState } from '@/pages/DashboardEditor/scripts/useEditorCanvasState'
import { useEditorChrome } from '@/pages/DashboardEditor/scripts/useEditorChrome'
import { useEditorMeta } from '@/pages/DashboardEditor/scripts/useEditorMeta'

/** 构造测试用大屏载荷。 */
function payload(): DashboardPayload {
  return {
    id: 'db1',
    projectId: 'p1',
    name: '一号大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    themeJson: {},
    chromeJson: {},
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    createdAt: '',
    updatedAt: 'v-1',
    nodes: [],
  }
}

enableAutoUnmount(afterEach)

/** 挂载画布尺寸与元数据联动测试宿主。 */
function mountEditor() {
  const host = defineComponent({
    /** 初始化元数据、外观与画布状态组合式函数。 */
    setup() {
      const dashboard = shallowRef<DashboardPayload | null>(payload())
      const meta = useEditorMeta(dashboard)
      const chrome = useEditorChrome(dashboard, meta)
      const canvas = useEditorCanvasState(dashboard, meta.draft)
      return { editor: { meta, chrome, canvas } }
    },
    render: () => null,
  })
  return mount(host).vm.editor
}

/** 验证画布设计尺寸的响应同步与区间限制。 */
describe('画布尺寸', () => {
  /** 验证修改草稿设计宽度后画布尺寸立即同步更新。 */
  it('改了草稿里的设计宽度，画布当场跟着变', () => {
    const { chrome, canvas } = mountEditor()

    chrome.setField('designWidth', 2560)

    expect(canvas.design.value).toEqual({ width: 2560, height: 1080 })
  })

  /** 验证超出允许范围的设计宽高会被钳制至合法区间。 */
  it('越界的设计尺寸夹回 320–20000，不让保存吃一个笼统的 422', () => {
    const { chrome, meta } = mountEditor()

    chrome.setField('designHeight', 300)
    chrome.setField('designWidth', 50000)

    expect(meta.draft.value?.designHeight).toBe(320)
    expect(meta.draft.value?.designWidth).toBe(20000)
  })
})
