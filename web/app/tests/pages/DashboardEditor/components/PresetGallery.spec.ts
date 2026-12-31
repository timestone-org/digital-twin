/** @fileoverview 预设缩略图使用当前配置、同一渲染器和可聚焦的选择按钮。 */
import type { ModuleManifest } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, type PropType } from 'vue'
import { describe, expect, it } from 'vitest'

import PresetGallery from '@/pages/DashboardEditor/components/PresetGallery.vue'

const Sample = defineComponent({
  props: {
    config: {
      type: Object as PropType<Record<string, string>>,
      required: true,
    },
  },
  setup: (props) => () =>
    h('span', [props.config.design, props.config.color].join('')),
})
const manifest: ModuleManifest = {
  type: 'demo',
  displayName: '样例',
  category: '装饰',
  description: '测试',
  defaultSize: { width: 300, height: 60 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: Sample }),
}
const presets = [
  { id: 'one', label: '第一款', hint: '第一种外观', config: { design: 'one' } },
  { id: 'two', label: '第二款', config: { design: 'two' } },
]

/** 外观预设缩略图预览与选择行为。 */
describe('外观预设缩略图', () => {
  /** 验证缩略图复用已配颜色并仅在点击按钮时发出选择事件。 */
  it('复用已配颜色、独立预览每款，仅点击时发出选择事件', async () => {
    const gallery = mount(PresetGallery, {
      props: {
        manifest,
        presets,
        config: { color: 'cyan', design: 'one' },
        active: new Set(['one']),
      },
    })
    await flushPromises()
    expect(gallery.findAll('[inert]').map((item) => item.text())).toEqual([
      'onecyan',
      'twocyan',
    ])
    expect(gallery.emitted('select')).toBeUndefined()
    const buttons = gallery.findAll('button')
    expect(buttons.map((button) => button.attributes('aria-pressed'))).toEqual([
      'true',
      'false',
    ])
    await buttons[1]?.trigger('click')
    expect(gallery.emitted('select')).toEqual([[presets[1]]])
    gallery.unmount()
  })
})
