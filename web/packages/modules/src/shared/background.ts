/**
 * @fileoverview 将背景图配置转换为可用的 CSS 背景属性值，区分空值、CSS 表达式与图片地址或素材引用。
 */
import { resolveImageValue } from './assetImage'

const CSS_VALUE_HEAD = /^(?:url\(|[a-z-]*gradient\(|var\()/i // CSS 背景表达式前缀匹配

/** 图片配置值的来源分类。 */
export type ImageSourceKind = 'empty' | 'css' | 'url'

/**
 * 判断输入值属于空值、CSS 表达式还是图片地址。
 * @param value 原始配置字符串
 */
export function imageSourceKind(value: string): ImageSourceKind {
  const text = value.trim()
  if (text === '') return 'empty'
  return CSS_VALUE_HEAD.test(text) ? 'css' : 'url'
}

/**
 * 生成铺满整宽且贴底的横幅背景样式值；CSS 表达式原样返回，地址与素材引用转换为背景图像声明。
 * @param value 原始配置字符串
 */
export function bannerBackground(value: string): string {
  const text = resolveImageValue(value).trim()
  const kind = imageSourceKind(text)
  if (kind === 'empty') return ''
  if (kind === 'css') return text
  return `url("${text.replace(/["\\\r\n]/g, '')}") center bottom / 100% 100% no-repeat`
}

/** 可直接用于样式绑定的背景图层属性集合；无图时 image 为空串。 */
export interface BackgroundLayer {
  /** background-image 属性值。 */
  image: string
  /** background-size 属性值；为空时不显式设置。 */
  size: string
  /** background-position 属性值；为空时不显式设置。 */
  position: string
  /** background-repeat 属性值；为空时不显式设置。 */
  repeat: string
}

// 空背景图层默认值
const NO_LAYER: BackgroundLayer = Object.freeze({
  image: '',
  size: '',
  position: '',
  repeat: '',
})

/**
 * 生成铺满容器的背景图层属性；CSS 表达式原样透传且留空铺法，地址与素材引用按居中覆盖不平铺处理。
 * @param value 原始配置字符串
 */
export function coverBackground(value: string): BackgroundLayer {
  const text = resolveImageValue(value).trim()
  const kind = imageSourceKind(text)
  if (kind === 'empty') return NO_LAYER
  if (kind === 'css') return { ...NO_LAYER, image: text }
  return {
    image: `url("${text.replace(/["\\\r\n]/g, '')}")`,
    size: 'cover',
    position: 'center',
    repeat: 'no-repeat',
  }
}
