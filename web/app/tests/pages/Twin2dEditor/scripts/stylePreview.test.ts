/**
 * @fileoverview 验证样式预览快照生成、示例槽位读数计算与预览框缩放变换契约。
 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dNodeStyle } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  TWIN_2D_PREVIEW_NODE_ID,
  twin2dPreviewFit,
  twin2dPreviewShots,
} from '@/pages/Twin2dEditor/scripts/stylePreview'

/** 在夹具样式归一化失败时抛出错误。 */
function throwMissing(): never {
  throw new Error('夹具样式没通过归一化')
}

// 包含数值槽、枚举槽与派生槽的测试节点样式
const STYLE: Twin2dNodeStyle =
  normalizeTwin2dConfig({
    styles: [
      {
        id: 'st',
        name: '换热器',
        size: { w: 120, h: 80 },
        slots: [
          { key: 'power', label: '功率', dataType: 'number', unit: 'kW' },
          {
            key: 'mode',
            label: '模式',
            dataType: 'enum',
            enumMap: { '3': '制热', '4': '制冷' },
          },
          {
            key: 'double',
            label: '两倍',
            kind: 'derived',
            dataType: 'number',
            expr: { kind: 'scale', of: { kind: 'slot', slot: 'power' }, by: 2 },
          },
        ],
        prims: [
          { id: 't1', kind: 'txt', src: { kind: 'slot', slot: 'power' } },
          { id: 't2', kind: 'txt', src: { kind: 'slot', slot: 'mode' } },
          { id: 't3', kind: 'txt', src: { kind: 'slot', slot: 'double' } },
        ],
      },
    ],
  }).styles[0] ?? throwMissing()

const BASE = { size: null, flipped: false, sample: 10 } as const // 默认预览选项

/**
 * 计算单帧预览快照，结果为空时抛出错误。
 * @param options 预览选项
 */
function shot(options: Parameters<typeof twin2dPreviewShots>[1]) {
  const first = twin2dPreviewShots(STYLE, options)[0]
  if (first === undefined) throw new Error('一帧预览都没算出来')
  return first
}

/** 验证预览临时节点的基础字段与尺寸覆盖。 */
describe('临时节点', () => {
  /** 验证临时节点使用固定 ID 且位姿归零。 */
  it('位姿归零、id 定死，一份预览只有一个节点', () => {
    const one = shot(BASE)

    expect(one.node.id).toBe(TWIN_2D_PREVIEW_NODE_ID)
    expect(one.node.styleId).toBe('st')
    expect(one.node.x).toBe(0)
    expect(one.node.y).toBe(0)
  })

  /** 验证未指定覆盖尺寸时采用样式默认尺寸。 */
  it('不给覆盖尺寸就跟样式自己的 size 走', () => {
    expect(shot(BASE).size).toEqual({ w: 120, h: 80 })
  })

  /** 验证指定覆盖尺寸时按覆盖值输出。 */
  it('给了覆盖尺寸就按覆盖的画', () => {
    expect(shot({ ...BASE, size: { w: 300, h: 40 } }).size).toEqual({
      w: 300,
      h: 40,
    })
  })

  /** 验证镜像选项同步反映在临时节点 flipX 字段。 */
  it('镜像那一档真的翻在节点上，不是只喂一档变体', () => {
    expect(shot({ ...BASE, flipped: true }).node.flipX).toBe(true)
    expect(shot(BASE).node.flipX).toBe(false)
  })
})

/** 验证预览示例读数与派生槽计算规则。 */
describe('示例读数', () => {
  /** 验证基础数值槽使用传入的示例值。 */
  it('数值槽喂进示例值', () => {
    expect(shot(BASE).readSlot('power')?.value).toBe(10)
  })

  /** 验证派生槽值随基础槽示例值自动算出。 */
  it('派生槽跟着算出来——走的是运行态那条缝合管线', () => {
    expect(shot(BASE).readSlot('double')?.value).toBe(20)
  })

  /** 验证枚举槽选取词表首个键作为示例读数。 */
  it('配了词表的槽取表里头一个键，好让词表看得见', () => {
    expect(shot(BASE).readSlot('mode')?.value).toBe(3)
  })

  /** 验证清空示例值后基础槽与派生槽均为空。 */
  it('清空示例读数时每个槽都无值，于是出自己的占位符', () => {
    const one = shot({ ...BASE, sample: null })

    expect(one.readSlot('power')?.value).toBeNull()
    expect(one.readSlot('double')?.value ?? null).toBeNull()
  })

  /** 验证槽位元信息随读数原样透传。 */
  it('槽位口径原样带出来，格式化不在这一层另开一份', () => {
    expect(shot(BASE).readSlot('power')?.slot.unit).toBe('kW')
  })

  /** 验证查询不存在的槽键返回 null。 */
  it('这份样式没有的槽键读不出东西来', () => {
    expect(shot(BASE).readSlot('nope')).toBeNull()
  })

  /** 验证槽位映射包含与 readSlot 一致的基础槽与派生槽读数。 */
  it('变体的 slot 与 has 两档读的是同一袋读数', () => {
    expect(shot(BASE).slots.get('power')).toBe(10)
    expect(shot(BASE).slots.get('double')).toBe(20)
  })

  /** 验证按槽覆盖值精准生效且支持单槽置空重算派生槽。 */
  it('按槽覆盖 slotOverrides 精准生效，支持单槽置空并实时驱动派生槽重算', () => {
    const custom = shot({
      ...BASE,
      slotOverrides: { power: 35, mode: 4 },
    })
    expect(custom.readSlot('power')?.value).toBe(35)
    expect(custom.readSlot('double')?.value).toBe(70)
    expect(custom.readSlot('mode')?.value).toBe(4)

    const nulled = shot({
      ...BASE,
      slotOverrides: { power: null },
    })
    expect(nulled.readSlot('power')?.value).toBeNull()
    expect(nulled.readSlot('double')?.value ?? null).toBeNull()
    expect(nulled.readSlot('mode')?.value).toBe(3)
  })
})

/** 验证预览缩放盒尺寸与 CSS 变换输出。 */
describe('缩放盒', () => {
  /** 验证缩放比例按两轴较紧一侧等比计算。 */
  it('按框等比缩，两轴取更紧的那一边', () => {
    const fit = twin2dPreviewFit({ w: 100, h: 100 }, { w: 200, h: 50 }, 3)

    expect(fit.transform).toContain('scale(0.5)')
  })

  /** 验证小尺寸符号放大倍数受上限封顶控制。 */
  it('小符号最多放大到封顶那一档，不按框铺满', () => {
    const fit = twin2dPreviewFit({ w: 200, h: 200 }, { w: 10, h: 10 }, 3)

    expect(fit.transform).toContain('scale(3)')
  })

  /** 验证变换字符串中 translate 位于 scale 之前。 */
  it('translate 排在 scale 左边', () => {
    const fit = twin2dPreviewFit({ w: 100, h: 100 }, { w: 50, h: 50 }, 3)

    expect(fit.transform).toBe('translate(-50%, -50%) scale(2)')
  })

  /** 验证缩放盒宽高直接对应节点逻辑宽高像素值。 */
  it('盒的宽高就是节点在画布坐标里占的宽高', () => {
    const fit = twin2dPreviewFit({ w: 100, h: 100 }, { w: 120, h: 80 }, 3)

    expect(fit.width).toBe('120px')
    expect(fit.height).toBe('80px')
  })
})
