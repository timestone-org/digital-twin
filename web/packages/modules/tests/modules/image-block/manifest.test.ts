/**
 * @fileoverview 验证图片块清单的身份声明、取值范围、条件显示与异步组件加载契约。
 */
import { describe, expect, it, vi } from 'vitest'

import manifest from '../../../src/modules/image-block/manifest'

/**
 * 按键名查找图片块清单配置字段。
 * @param key 字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/**
 * 读取指定枚举字段的全部选项取值。
 * @param key 字段键名
 */
function optionValues(key: string): unknown[] {
  return (field(key)?.options ?? []).map((option) => option.value)
}

/** 校验图片块清单的基础分类、交互与内容键声明。 */
describe('图片块清单的声明', () => {
  /** 确认模块分类为装饰且不套用卡片边框和容器属性。 */
  it('是装饰模块：不套卡片框、不是容器、不钉区域', () => {
    expect(manifest.type).toBe('image-block')
    expect(manifest.category).toBe('装饰')
    expect(manifest.chrome).toBe('bare')
    expect(manifest.isContainer).toBeUndefined()
    expect(manifest.region).toBeUndefined()
  })

  /** 确认点击交由宿主处理且模块自身不上抛联动事件。 */
  it('整块可点交给宿主，模块自己不上抛联动事件', () => {
    expect(manifest.hostClickable).toBe(true)
    expect(manifest.emitsInteractions).toBeUndefined()
  })

  /** 确认图片块不声明任何数据绑定槽。 */
  it('自己不取数——按读数换图请用状态类模块', () => {
    expect(manifest.bindings).toEqual([])
  })

  /** 确认内容键完整列出标题、来源、替代文与占位文案。 */
  it('套用外观不会覆盖图片内容与替代文案', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      'src',
      'alt',
      'emptyText',
      'errorText',
    ])
  })

  /** 确认全部配置字段均定义了缺省值。 */
  it('每个配置字段都有缺省，摊得出一份完整配置', () => {
    const missing = manifest.configSchema
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual([])
  })
})

/** 校验图片块清单各字段类型、枚举集合与默认范围。 */
describe('图片块清单的取值范围', () => {
  /** 确认图片来源字段采用 image 控件类型。 */
  it('图片来源走 image 控件，属性面板才给得出预览', () => {
    expect(field('src')).toMatchObject({ type: 'image', default: '' })
  })

  /** 确认填充方式与裁剪定位枚举与组件白名单一致。 */
  it('填充方式与裁剪定位与组件的白名单逐一对上', () => {
    expect(optionValues('fit')).toEqual(['contain', 'cover', 'fill'])
    expect(optionValues('position')).toEqual([
      'center',
      'top',
      'bottom',
      'left',
      'right',
    ])
  })

  /** 确认平铺枚举与组件白名单一致且默认为不平铺。 */
  it('平铺四档与组件的白名单逐一对上，缺省是不平铺', () => {
    expect(optionValues('repeat')).toEqual([
      'no-repeat',
      'repeat',
      'repeat-x',
      'repeat-y',
    ])
    expect(field('repeat')?.default).toBe('no-repeat')
  })

  /** 确认未配图和失败占位文案默认值符合预期。 */
  it('两句占位文案的缺省与组件里的兜底逐字同值', () => {
    expect(field('emptyText')?.default).toBe('未设置图片')
    expect(field('errorText')?.default).toBe('图片加载失败')
  })

  /** 确认各滤镜字段默认值与上下界配置正确。 */
  it('百分比档的缺省就是「不加这一档滤镜」', () => {
    expect(field('brightness')).toMatchObject({ default: 100, max: 300 })
    expect(field('contrast')).toMatchObject({ default: 100, max: 300 })
    expect(field('saturate')).toMatchObject({ default: 100, max: 300 })
    expect(field('grayscale')).toMatchObject({ default: 0, max: 100 })
    expect(field('blur')).toMatchObject({ default: 0, max: 50 })
    expect(field('invert')).toMatchObject({ default: 0, min: 0, max: 100 })
    expect(field('sepia')).toMatchObject({ default: 0, min: 0, max: 100 })
  })

  /** 确认旋转与色相字段支持 -180 到 180 完整范围。 */
  it('旋转与色相都覆盖整圈的两个方向', () => {
    expect(field('rotate')).toMatchObject({ default: 0, min: -180, max: 180 })
    expect(field('hueRotate')).toMatchObject({
      default: 0,
      min: -180,
      max: 180,
    })
  })

  /** 确认不透明度帮助文本标明 0–100 百分比量纲。 */
  it('不透明度的 help 写明量纲是 0–100', () => {
    expect(field('opacity')?.help).toContain('0–100')
  })
})

/** 校验图片块组件的异步加载能力。 */
describe('图片块清单的渲染组件', () => {
  /** 确认清单通过异步工厂返回已定义的默认组件。 */
  it('渲染组件是异步装载的，清单本身不把它拽进首屏包体', async () => {
    const loaded = await vi.waitFor(() => manifest.component())

    expect(loaded.default).toBeDefined()
  })
})

/** 确认定位配置仅在等比填充模式下显示。 */
it('拉伸填满没有对齐余量，定位只提供给等比填充', () => {
  expect(field('position')?.when).toEqual({
    key: 'fit',
    in: ['contain', 'cover'],
  })
})
