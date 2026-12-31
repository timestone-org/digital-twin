/**
 * @fileoverview 验证大屏设计尺寸预设表、尺寸夹取、预设反查与比例角标文案规则。
 */
import { describe, expect, it } from 'vitest'

import {
  CUSTOM_PRESET_ID,
  DEFAULT_DESIGN_HEIGHT,
  DEFAULT_DESIGN_WIDTH,
  RATIO_PRESETS,
  RATIO_PRESET_OPTIONS,
  aspectLabel,
  clampDesignSize,
  findPreset,
  presetIdFor,
} from '@/pages/Home/scripts/ratioPresets'

/** 设计尺寸夹取规则契约。 */
describe('夹取设计尺寸', () => {
  /** 验证小于下界的尺寸夹取至最小像素值。 */
  it('小于下界的拉回下界', () => {
    expect(clampDesignSize(10)).toBe(320)
  })

  /** 验证大于上界的尺寸夹取至最大像素值。 */
  it('大于上界的拉回上界', () => {
    expect(clampDesignSize(99999)).toBe(7680)
  })

  /** 验证小数尺寸四舍五入为整数像素。 */
  it('小数四舍五入成整像素', () => {
    expect(clampDesignSize(1920.6)).toBe(1921)
  })

  /** 验证非有限数值回落至最小尺寸。 */
  it('非有限数回落到下界而不是 NaN', () => {
    expect(clampDesignSize(Number.NaN)).toBe(320)
  })
})

/** 预设查询与反查契约。 */
describe('预设反查', () => {
  /** 验证匹配预设尺寸时返回对应预设标识。 */
  it('命中预设时给出它的 id', () => {
    expect(presetIdFor(DEFAULT_DESIGN_WIDTH, DEFAULT_DESIGN_HEIGHT)).toBe('fhd')
  })

  /** 验证未命中任何预设时返回自定义标识。 */
  it('没命中任何预设时是自定义', () => {
    expect(presetIdFor(1234, 567)).toBe(CUSTOM_PRESET_ID)
  })

  /** 验证可按标识获取对应的预设定义。 */
  it('按 id 取得到预设本身', () => {
    expect(findPreset('portrait')).toEqual({
      id: 'portrait',
      label: '竖屏 · 9:16',
      width: 1080,
      height: 1920,
    })
  })

  /** 验证自定义或未知标识返回空值。 */
  it('自定义与未知 id 都取不到预设，调用方据此不动宽高', () => {
    expect(findPreset(CUSTOM_PRESET_ID)).toBeUndefined()
    expect(findPreset('没这个')).toBeUndefined()
  })
})

/** 预设集合与下拉选项契约。 */
describe('预设表本身', () => {
  /** 验证包含常见屏幕形态且尺寸均处于合法区间。 */
  it('横屏竖屏与带鱼屏都有，且尺寸都在合法区间里', () => {
    const ids = RATIO_PRESETS.map((preset) => preset.id)
    expect(ids).toContain('fhd')
    expect(ids).toContain('portrait')
    expect(ids).toContain('ultrawide')
    for (const preset of RATIO_PRESETS) {
      expect(clampDesignSize(preset.width)).toBe(preset.width)
      expect(clampDesignSize(preset.height)).toBe(preset.height)
    }
  })

  /** 验证下拉选项末尾始终包含自定义项。 */
  it('下拉选项末尾恒挂自定义，否则手改宽高后下拉会退回占位文案', () => {
    const last = RATIO_PRESET_OPTIONS[RATIO_PRESET_OPTIONS.length - 1]
    expect(last?.value).toBe(CUSTOM_PRESET_ID)
    expect(RATIO_PRESET_OPTIONS).toHaveLength(RATIO_PRESETS.length + 1)
  })
})

/** 比例角标格式化契约。 */
describe('比例角标文案', () => {
  /** 验证标准比例显示化简比值而非常规比例显示原始像素尺寸。 */
  it('标准比例化简输出，非标怪比例直接展示真实像素尺寸', () => {
    expect(aspectLabel(1920, 1080)).toBe('16:9')
    expect(aspectLabel(2560, 1080)).toBe('64:27')
    expect(aspectLabel(1080, 1920)).toBe('9:16')
    expect(aspectLabel(1920, 993)).toBe('1920×993')
    expect(aspectLabel(1000, 999)).toBe('1000×999')
  })

  /** 验证非正数或非有限尺寸返回破折号。 */
  it('非正数与非有限数回落破折号', () => {
    expect(aspectLabel(0, 1080)).toBe('—')
    expect(aspectLabel(1920, -10)).toBe('—')
    expect(aspectLabel(Number.NaN, 1080)).toBe('—')
  })
})
