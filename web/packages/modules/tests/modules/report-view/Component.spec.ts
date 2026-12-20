/** @fileoverview 验证报告展示模块的按需加载、缺失宿主提示与配置透传行为。 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent } from 'vue'
import Component from '../../../src/modules/report-view/Component.vue'
import manifest from '../../../src/modules/report-view/manifest'
import { configureReportHost } from '../../../src/modules/report-view/host'

afterEach(() => configureReportHost(null))
/** 报告展示模块宿主适配与配置透传测试。 */
describe('报告展示节点', () => {
  /** 校验组件按需加载且缺少宿主时展示提示文案。 */
  it('组件按需加载且缺宿主明确说明', async () => {
    expect((await manifest.component()).default).toBe(Component)
    const wrapper = mount(Component, { props: { config: {}, values: {} } })
    expect(wrapper.text()).toContain('当前环境未提供报告展示能力')
    wrapper.unmount()
  })
  /** 校验模板编码裁剪空白且刷新间隔按上限透传给宿主。 */
  it('模板编码与刷新间隔透传给宿主', () => {
    const host = defineComponent({
      props: { templateCode: String, refreshSeconds: Number },
      template: '<p>{{ templateCode }} / {{ refreshSeconds }}</p>',
    })
    configureReportHost(host)
    const wrapper = mount(Component, {
      props: {
        config: {
          title: '最新报告',
          templateCode: ' green ',
          refreshSeconds: 9999,
        },
        values: {},
      },
    })
    expect(wrapper.text()).toContain('green / 3600')
    expect(wrapper.text()).toContain('最新报告')
    wrapper.unmount()
  })
})
