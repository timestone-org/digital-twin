/**
 * @fileoverview 验证图片块组件的来源解析、素材引用、异常占位、画面调节与滤镜渲染契约。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import Component from '../../../src/modules/image-block/Component.vue'
import imageBlockManifest from '../../../src/modules/image-block/manifest'
import {
  __resetAssetImages,
  configureAssetImages,
} from '../../../src/shared/assetImage'
import { configDefaults } from '../../../src/shared/config'

const URL_SRC = 'https://example.com/plant.png' // 示例远程图片地址
const CSS_SRC = 'url(/tile.png)' // 示例 CSS 背景图片值

/**
 * 挂载图片块组件。
 * @param config 图片块配置对象
 */
function render(config: Record<string, unknown> = {}) {
  return mount(Component, { props: { config, values: {} } })
}

/**
 * 读取图片节点的内联样式字符串。
 * @param config 图片块配置对象
 */
function imageStyle(config: Record<string, unknown>): string {
  return render(config).get('img').attributes('style') ?? ''
}

/**
 * 读取 CSS 背景层节点的内联样式字符串。
 * @param config 图片块附加配置对象
 */
function cssStyle(config: Record<string, unknown>): string {
  return (
    render({ src: CSS_SRC, ...config })
      .get('.dt-image-block__css')
      .attributes('style') ?? ''
  )
}

/** 校验图片块不同来源输入的渲染分支。 */
describe('图片块的来源', () => {
  /** 确认空来源显示默认占位文案且不渲染图片节点。 */
  it('没填时画占位，不渲染必然加载失败的图', () => {
    const wrapper = render({})

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.get('.dt-image-block__empty').text()).toBe('未设置图片')
  })

  /** 确认未配图占位文案支持自定义或置空。 */
  it('未配图的占位文案可改写，留空则一个字都不显示', () => {
    expect(
      render({ emptyText: '待接入监控画面' })
        .get('.dt-image-block__empty')
        .text(),
    ).toBe('待接入监控画面')
    expect(render({ emptyText: '' }).get('.dt-image-block__empty').text()).toBe(
      '',
    )
  })

  /** 确认纯空白来源按未填写处理。 */
  it('一串空白算没填', () => {
    expect(render({ src: '   ' }).find('img').exists()).toBe(false)
  })

  /** 确认图片地址在写入 src 属性前去除首尾空白。 */
  it('地址前后的空白被去掉后才进 src', () => {
    const wrapper = render({ src: `  ${URL_SRC}  ` })

    expect(wrapper.get('img').attributes('src')).toBe(URL_SRC)
  })

  /** 确认 CSS 图像值通过背景层样式渲染。 */
  it('CSS 值走背景层，不塞进 img', () => {
    const wrapper = render({ src: 'linear-gradient(#000, #fff)' })

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.get('.dt-image-block__css').attributes('style')).toContain(
      'background-image: linear-gradient(#000, #fff)',
    )
  })

  /** 确认替代文本属性正确传递至 img 节点。 */
  it('替代文字落到 img 上', () => {
    const wrapper = render({ src: URL_SRC, alt: '厂区俯视图' })

    expect(wrapper.get('img').attributes('alt')).toBe('厂区俯视图')
  })
})

afterEach(() => {
  __resetAssetImages()
})

/** 校验图片块素材引用的解析与失败兜底。 */
describe('图片块的素材引用', () => {
  const ASSET_REF = 'asset:018f3a2b-4c5d-7e8f-9a0b-1c2d3e4f5a6b'
  const ASSET_URL = '/oss/images/018f3a2b-4c5d-7e8f-9a0b-1c2d3e4f5a6b'

  /** 确认素材引用经解析函数转换为图片地址后渲染。 */
  it('引用摊成地址后才进 img', () => {
    configureAssetImages(() => ASSET_URL)

    expect(render({ src: ASSET_REF }).get('img').attributes('src')).toBe(
      ASSET_URL,
    )
  })

  /** 确认原始素材引用标识符不会直接写入 img src。 */
  it('引用绝不原样塞进 img', () => {
    configureAssetImages(() => ASSET_URL)

    expect(render({ src: ASSET_REF }).get('img').attributes('src')).not.toBe(
      ASSET_REF,
    )
  })

  /** 确认素材引用无法解析时显示加载失败占位文案。 */
  it('摊不出地址时画的是加载失败那句，不是未配图那句', () => {
    const wrapper = render({ src: ASSET_REF })

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.get('.dt-image-block__empty').text()).toBe('图片加载失败')
  })

  /** 确认素材解析失败时的占位文案支持自定义。 */
  it('摊不出地址时那句文案照样可改写', () => {
    expect(
      render({ src: ASSET_REF, errorText: '素材已删除' })
        .get('.dt-image-block__empty')
        .text(),
    ).toBe('素材已删除')
  })
})

/** 校验图片加载失败与地址切换重试行为。 */
describe('图片块的取数失败', () => {
  /** 确认触发图片错误事件后切换为失败占位。 */
  it('取不回图时换成占位，而不是留一个碎图图标', async () => {
    const wrapper = render({ src: URL_SRC })
    await wrapper.get('img').trigger('error')

    expect(wrapper.find('img').exists()).toBe(false)
    expect(wrapper.get('.dt-image-block__empty').text()).toBe('图片加载失败')
  })

  /** 确认加载失败占位文案独立于未配图文案且可自定义。 */
  it('加载失败的占位文案可改写，与未配图那句各说各的', async () => {
    const wrapper = render({
      src: URL_SRC,
      errorText: '相机离线',
      emptyText: '未接相机',
    })
    await wrapper.get('img').trigger('error')

    expect(wrapper.get('.dt-image-block__empty').text()).toBe('相机离线')
  })

  /** 确认变更图片地址后重置失败状态并重新渲染图片。 */
  it('换了地址就重新试一次，不把上一张的失败带过来', async () => {
    const wrapper = render({ src: URL_SRC })
    await wrapper.get('img').trigger('error')
    await wrapper.setProps({ config: { src: 'https://example.com/other.png' } })

    expect(wrapper.get('img').attributes('src')).toBe(
      'https://example.com/other.png',
    )
  })
})

/** 校验填充、定位、透明度、圆角、平铺与变换样式调节。 */
describe('图片块的画面调节', () => {
  /** 确认缺省调节参数生成基础样式且省略无关属性。 */
  it('缺省是完整显示、居中、不透明，且不注入圆角与滤镜', () => {
    const style = imageStyle({ src: URL_SRC })

    expect(style).toContain('object-fit: contain')
    expect(style).toContain('object-position: center')
    expect(style).toContain('opacity: 1')
    expect(style).not.toContain('border-radius')
    expect(style).not.toContain('filter')
    expect(style).not.toContain('transform')
  })

  /** 确认非法填充方式回落为 contain。 */
  it('清单里没有的填充方式回落完整显示，不让浏览器退成拉伸', () => {
    expect(imageStyle({ src: URL_SRC, fit: 'squeeze' })).toContain(
      'object-fit: contain',
    )
  })

  /** 确认 CSS 背景分支将 fill 映射为拉伸尺寸声明。 */
  it('填充方式在 CSS 值那条路上换算成 background-size', () => {
    const wrapper = render({ src: 'url(/logo.png)', fit: 'fill' })

    expect(wrapper.get('.dt-image-block__css').attributes('style')).toContain(
      'background-size: 100% 100%',
    )
  })

  /** 确认定位选项同时作用于 img 与 CSS 背景层。 */
  it('裁剪定位两条路都认', () => {
    expect(
      imageStyle({ src: URL_SRC, fit: 'cover', position: 'top' }),
    ).toContain('object-position: top')
    expect(
      render({ src: 'url(/logo.png)', position: 'top' })
        .get('.dt-image-block__css')
        .attributes('style'),
    ).toContain('background-position: center top')
  })

  /** 确认不透明度百分比按 0 到 100 钳制并换算为小数。 */
  it('不透明度按百分比换算，越界先夹回 0..100', () => {
    expect(imageStyle({ src: URL_SRC, opacity: 40 })).toContain('opacity: 0.4')
    expect(imageStyle({ src: URL_SRC, opacity: 999 })).toContain('opacity: 1')
    expect(imageStyle({ src: URL_SRC, opacity: -20 })).toContain('opacity: 0')
  })

  /** 确认圆角为零时不输出 border-radius 样式。 */
  it('圆角为 0 时不注入', () => {
    expect(imageStyle({ src: URL_SRC, rounded: 12 })).toContain(
      'border-radius: 12px',
    )
    expect(imageStyle({ src: URL_SRC, rounded: 0 })).not.toContain(
      'border-radius',
    )
  })

  /** 确认 CSS 背景层默认不平铺并按配置输出平铺模式。 */
  it('CSS 值那条路缺省不平铺，配了才铺', () => {
    expect(cssStyle({})).toContain('background-repeat: no-repeat')
    expect(cssStyle({ repeat: 'repeat' })).toContain(
      'background-repeat: repeat',
    )
    expect(cssStyle({ repeat: 'repeat-x' })).toContain(
      'background-repeat: repeat-x',
    )
  })

  /** 确认非法平铺取值回落为 no-repeat。 */
  it('清单里没有的平铺档回落不平铺，不让脏值把底纹铺满', () => {
    expect(cssStyle({ repeat: 'round' })).toContain(
      'background-repeat: no-repeat',
    )
  })

  /** 确认水平翻转、垂直翻转与旋转角度组合为 transform 声明。 */
  it('翻转与旋转拼成一条 transform', () => {
    const style = imageStyle({
      src: URL_SRC,
      flipX: true,
      flipY: true,
      rotate: 90,
    })

    expect(style).toContain('transform: scaleX(-1) scaleY(-1) rotate(90deg)')
  })
})

/** 校验图片块滤镜拼接与边界钳制行为。 */
describe('图片块的滤镜', () => {
  /** 确认多项滤镜参数按顺序合并为单条 filter 声明。 */
  it('几档滤镜按顺序拼成一条声明', () => {
    const style = imageStyle({
      src: URL_SRC,
      blur: 2,
      grayscale: 50,
      brightness: 120,
      contrast: 90,
      saturate: 150,
    })

    expect(style).toContain(
      'filter: blur(2px) grayscale(50%) brightness(120%) contrast(90%) saturate(150%)',
    )
  })

  /** 确认恒等默认值滤镜项不写入 filter 声明。 */
  it('等于缺省的百分比档不写进去，不给浏览器一条恒等的滤镜', () => {
    expect(
      imageStyle({ src: URL_SRC, brightness: 100, contrast: 100 }),
    ).not.toContain('filter')
  })

  /** 确认非角度类滤镜负值被钳制为零。 */
  it('负值先夹到 0，免得整条 filter 声明作废、其他几档一起失效', () => {
    const style = imageStyle({ src: URL_SRC, brightness: -50, blur: -3 })

    expect(style).toContain('filter: brightness(0%)')
    expect(style).not.toContain('blur')
  })

  /** 确认色相、反相和褪色滤镜按顺序追加输出。 */
  it('色相、反相、褪色三档接在原有几档后面', () => {
    const style = imageStyle({
      src: URL_SRC,
      saturate: 150,
      hueRotate: 90,
      invert: 30,
      sepia: 20,
    })

    expect(style).toContain(
      'filter: saturate(150%) hue-rotate(90deg) invert(30%) sepia(20%)',
    )
  })

  /** 确认色相旋转滤镜保留负角度值。 */
  it('色相是角度不是数量，负值原样写进去', () => {
    expect(imageStyle({ src: URL_SRC, hueRotate: -45 })).toContain(
      'filter: hue-rotate(-45deg)',
    )
  })

  /** 确认色相、反相和褪色默认值不输出 filter 声明。 */
  it('三档的缺省都是恒等，一条滤镜都不写', () => {
    expect(
      imageStyle({ src: URL_SRC, hueRotate: 0, invert: 0, sepia: 0 }),
    ).not.toContain('filter')
  })

  /** 确认反相和褪色负值钳制为零且不生成无效滤镜。 */
  it('反相与褪色的负值先夹到 0，不整条作废', () => {
    expect(imageStyle({ src: URL_SRC, invert: -10, sepia: -10 })).not.toContain(
      'filter',
    )
  })
})

/** 校验空配置与清单缺省配置的渲染一致性。 */
describe('图片块的存量渲染', () => {
  /** 确认缺省展开配置与空配置生成完全相同的 HTML。 */
  it('空配置与清单缺省摊出来的配置渲染逐字相同', () => {
    const defaults = configDefaults(imageBlockManifest.configSchema)

    expect(render(defaults).html()).toBe(render({}).html())
    expect(render({ ...defaults, src: URL_SRC }).html()).toBe(
      render({ src: URL_SRC }).html(),
    )
    expect(render({ ...defaults, src: CSS_SRC }).html()).toBe(
      render({ src: CSS_SRC }).html(),
    )
  })
})

/** 校验图片块可选标题栏的显隐与文案输出。 */
describe('图片块的标题栏', () => {
  /** 确认未填写标题时不渲染标题栏元素。 */
  it('没填标题就不画标题栏', () => {
    expect(render({ src: URL_SRC }).find('.module-title-bar').exists()).toBe(
      false,
    )
  })

  /** 确认填写标题时按原文渲染标题栏文本。 */
  it('填了标题才画，文字原样上屏', () => {
    const wrapper = render({ src: URL_SRC, title: '厂区 Logo' })

    expect(wrapper.get('.module-title-bar__text').text()).toBe('厂区 Logo')
  })
})
