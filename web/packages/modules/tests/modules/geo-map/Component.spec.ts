/**
 * @fileoverview 验证地理地图组件的离线底图投影、区域高亮、站点标记与交互契约。
 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import Component from '../../../src/modules/geo-map/Component.vue'
import manifest from '../../../src/modules/geo-map/manifest'
import { project, regionViews } from '../../../src/modules/geo-map/geometry'

/** 校验地理地图组件的几何投影、标记渲染与交互行为。 */
describe('地理地图', () => {
  /** 确认清单按需加载返回真实地理地图组件。 */
  it('按需载入真实组件', async () => {
    expect((await manifest.component()).default).toBe(Component)
  })
  /** 确认高亮区域选项覆盖底图有名区域且空值不高亮边界。 */
  it('高亮区域可从底图的全部有名区域选择，清除后不高亮空名边界', () => {
    const wrapper = mount(Component, {
      props: { config: { highlightRegion: '' }, values: {} },
    })
    const names = wrapper
      .findAll('path title')
      .map((title) => title.text())
      .filter(Boolean)
    const field = manifest.configSchema.find(
      (item) => item.key === 'highlightRegion',
    )
    expect(field?.options?.map(({ value }) => value)).toEqual(['', ...names])
    expect(wrapper.find('.geo-map__highlight').exists()).toBe(false)
    wrapper.unmount()
  })
  /** 确认省域聚焦模式同步投影站点并支持切换立体地形与全国图。 */
  it('聚焦省域时同步投影站点，并可切换立体地形与全国图', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          focusRegion: true,
          highlightRegion: '安徽省',
          relief: true,
          markers: [{ label: '阜阳', lng: 115.81, lat: 32.89 }],
        },
        values: {},
      },
    })
    expect(wrapper.findAll('path title').map((title) => title.text())).toEqual([
      '安徽省',
    ])
    expect(wrapper.get('.geo-map__depth path').attributes('style')).toMatch(
      /--depth-light: (18|26|34|42)%/,
    )
    expect(
      Number(wrapper.get('.geo-map__marker circle').attributes('cx')),
    ).toBeGreaterThan(0)
    await wrapper.setProps({
      config: { focusRegion: true, highlightRegion: '未知' },
    })
    expect(wrapper.findAll('path title')).toHaveLength(35)
    expect(wrapper.find('.geo-map__depth').exists()).toBe(false)
  })

  /** 确认自定义区域与站点共享投影且参考点保持不可交互。 */
  it('自定义区域与站点共用投影，未绑定的参考点保持纯地名', async () => {
    const markers = [
      { label: '主站', lng: 1, lat: 1, unit: 'kW' },
      { label: '地名', interactive: false },
    ]
    const boundaries = {
      features: [
        {
          properties: { name: '局部', center: [1, 1] },
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [0, 0],
                [2, 0],
                [1, 2],
                [0, 0],
              ],
            ],
          },
        },
      ],
    }
    const wrapper = mount(Component, {
      props: {
        config: { markers, boundaries, relief: true, bearing: 20 },
        values: { markerValues: [{ value: 0 }] },
        meta: {
          slots: { 'markerValues[0].value': { state: 'ok', isStale: true } },
        },
      },
    })
    expect(wrapper.findAll('path title').map((el) => el.text())).toEqual([
      '局部',
    ])
    expect(wrapper.get('[role="button"]').text()).toContain('kW')
    expect(wrapper.get('.geo-map__label-pill--metric').text()).toContain('陈旧')
    expect(wrapper.findAll('[role="button"]')).toHaveLength(1)
    expect(wrapper.get('.geo-map__marker circle').attributes('cx')).toEqual(
      wrapper.get('g > path + circle').attributes('cx'),
    )
    await wrapper.findAll('.geo-map__marker')[1]?.trigger('click')
    expect(wrapper.emitted('interaction')).toBeUndefined()
    await wrapper.setProps({
      meta: {
        slots: {
          'markerValues[0].value': { state: 'error', message: '读取失败' },
        },
      },
    })
    expect(wrapper.get('.geo-map__label-pill--metric').text()).toContain(
      '读取失败',
    )
    expect(manifest.bindingRowCounts?.({ markers })).toEqual({
      markerValues: 2,
    })
    expect(
      manifest.bindingRowLabels?.({ markers })['markerValues[0].value']?.title,
    ).toBe('主站')
  })

  /** 确认投影函数按中心点与缩放参数输出有限设计坐标。 */
  it('中心点和缩放使用设计坐标', () => {
    expect(project(104, 35.5, {})).toEqual({ x: 500, y: 330 })
    expect(project(110, 35.5, { zoom: 1 }).x).toBe(542)
    expect(Number.isFinite(project(104, 100, {}).y)).toBe(true)
  })
  /** 确认区域视图生成逻辑拒绝非法短环并兼容缺失中心点。 */
  it('拒绝短环，支持单多边形与缺失中心', () => {
    const rows = regionViews(
      {
        features: [
          {
            properties: { name: '省份' },
            geometry: {
              type: 'Polygon',
              coordinates: [[[0, 0], ['bad'], [1, 1]]],
            },
          },
        ],
      },
      {},
    )
    expect(rows[0]?.path).toBe('')
    expect(rows[0]?.center).toBeNull()
    expect(regionViews(null, {})).toEqual([])
  })
  /** 确认切换站点涟漪与标签样式后保留键盘触发交互值。 */
  it('切换站点涟漪与颜色保留键盘点击值', async () => {
    const markers = [{ label: '北站', color: 'red' }]
    const wrapper = mount(Component, {
      props: { config: { markers }, values: {} },
    })
    expect(wrapper.find('.geo-map--ripple').exists()).toBe(false)
    await wrapper.setProps({
      config: { markers, markerRipple: true, markerLabelPill: true },
    })
    expect(
      wrapper.get('.geo-map--ripple .geo-map__marker').attributes('style'),
    ).toContain('color: red')
    expect(wrapper.get('.geo-map__label-pill').text()).toBe('北站')
    await wrapper.get('[role="button"]').trigger('keydown.enter')
    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'click', value: '北站' }],
    ])
  })

  /** 确认省级轮廓渲染、区域高亮及站点点击事件正常。 */
  it('省级轮廓、高亮及站点点击正常', async () => {
    const wrapper = mount(Component, {
      props: {
        config: {
          title: '地图',
          highlightRegion: '安徽省',
          markers: [{ label: '示例站点', lng: 117, lat: 31 }],
        },
        values: {},
      },
    })
    expect(wrapper.findAll('path').length).toBe(35)
    expect(wrapper.findAll('.geo-map__highlight').length).toBe(1)
    await wrapper.get('[role="button"]').trigger('click')
    expect(wrapper.emitted('interaction')).toEqual([
      [{ event: 'click', value: '示例站点' }],
    ])
    await wrapper.setProps({
      config: { showCapitals: false, showCapitalLabel: false, markers: [{}] },
    })
    expect(wrapper.findAll('.geo-map__label')).toHaveLength(0)
    wrapper.unmount()
  })
})
