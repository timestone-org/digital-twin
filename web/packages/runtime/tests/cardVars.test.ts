/** @fileoverview 验证卡片外观变量映射、修饰类生成、两级合并与整格解析规则。 */
import { describe, expect, it } from 'vitest'

import {
  CARD_BORDER_STYLE_OPTIONS,
  cardChromeClasses,
  cardVars,
  isChromeFrameless,
  mergeCardChrome,
  normalizeCardBorderStyle,
  resolveCardChrome,
} from '../src/cardVars'

/** 验证未设置或无效输入时不产出对应样式变量。 */
describe('未设置 = 不写值', () => {
  /** 验证旋转、斜切与透视独立配置及零值保持原几何。 */
  it('旋转、斜切和透视可以独立配置；零值保持原画布几何', () => {
    expect(cardVars({ panelSkewX: 0, panelSkewY: 0, panelYaw: 0 })).toEqual({})
    expect(cardVars({ panelSkewY: 4 })).toEqual({
      '--card-projection': 'skew(0deg, 4deg)',
    })
    expect(
      cardVars({
        panelAngle: 2,
        panelSkewX: '-40',
        panelSkewY: 3,
        panelYaw: 50,
      }),
    ).toEqual({
      '--card-angle': '2deg',
      '--card-projection':
        'perspective(1600px) rotateY(30deg) skew(-15deg, 3deg)',
    })
    expect(cardVars({ panelYaw: -12 })).toEqual({
      '--card-projection': 'perspective(1600px) rotateY(-12deg)',
    })
  })

  /** 验证空配置不产出变量且仅保留基础角标载体类。 */
  it('空袋子一个变量都不产出，只剩四角那个恒挂的载体类', () => {
    expect(cardVars({})).toEqual({})
    expect(cardChromeClasses({})).toEqual(['dt-corners'])
  })

  /** 验证空串、空值与未定义值均按未设置处理。 */
  it('空串与 null 一律当作没填', () => {
    expect(
      cardVars({ bg: '', border: null, titleBarColor: undefined }),
    ).toEqual({})
  })

  /** 验证无法解析为有效数值的输入不产出样式变量。 */
  it('解析不出数的脏值不产出变量，绝不把 NaN 写进样式', () => {
    expect(cardVars({ radius: 'x', cornerSize: {}, hoverLift: [] })).toEqual({})
    expect(
      cardVars({ radius: Number.NaN, titleFontWeight: Number.NaN }),
    ).toEqual({})
  })

  /** 验证对象与布尔值不会透传为非法样式声明。 */
  it('对象与布尔进不了原样透传的那几项，硬塞会变成不生效的声明', () => {
    expect(cardVars({ bg: { r: 1 }, titleBarColor: true })).toEqual({})
  })
})

/** 验证数值属性单位转换与边界容错规则。 */
describe('数值的单位与容错', () => {
  /** 验证长度、时长与比例数值分别附加正确单位。 */
  it('长度类带 px、时长类带 s、比例类不带单位', () => {
    expect(
      cardVars({
        radius: 4,
        titlePulseDuration: 2.5,
        cornerOpacity: 0.9,
      }),
    ).toEqual({
      '--card-radius': '4px',
      '--card-title-anim-dur': '2.5s',
      '--card-corner-opacity': '0.9',
    })
  })

  /** 验证数字字符串按数值解析。 */
  it('数字串按数值解读，后端 JSON 里的 10 与 "10" 等价', () => {
    expect(cardVars({ cornerSize: '10' })).toEqual({
      '--card-corner-size': '10px',
    })
  })

  /** 验证零与负数可作为合法取值输出。 */
  it('0 与负数是合法取值，角标偏移的平台现值就是 -1', () => {
    expect(cardVars({ cornerOffset: -1, titleLetterSpacing: 0 })).toEqual({
      '--card-corner-off': '-1px',
      '--card-title-ls': '0px',
    })
  })

  /** 验证竖条与文字间距非正时按未设置处理。 */
  it('竖条与文字间距 ≤0 按未设置处理，否则竖条会贴死首字', () => {
    expect(cardVars({ titleGap: 0 })).toEqual({})
    expect(cardVars({ titleGap: 8 })).toEqual({ '--card-title-gap': '8px' })
  })
})

/** 验证布尔开关的严格判定规则。 */
describe('布尔只认严格 true / false', () => {
  /** 验证四角与标题仅在显式为 false 时注入隐藏声明。 */
  it('四角与标题只在显式关闭时注入 none，缺省与 true 都走继承', () => {
    expect(cardVars({ corners: true, showTitle: true })).toEqual({})
    expect(cardVars({ corners: false, showTitle: false })).toEqual({
      '--card-corner-display': 'none',
      '--card-title-display': 'none',
    })
  })

  /** 验证字符串形式的布尔值不会触发动效变量。 */
  it('字符串 false 不会把动效意外点亮', () => {
    expect(cardVars({ borderPulse: 'false', titlePulse: 'true' })).toEqual({})
  })

  /** 验证贯穿竖条选项同时注入满高与拉伸对齐变量。 */
  it('竖条贯穿整行要满高与拉伸对齐两件套，只给高度不会被拉开', () => {
    expect(cardVars({ titleBarFull: true })).toEqual({
      '--card-title-bar-h': '100%',
      '--card-title-bar-align': 'stretch',
    })
  })
})

/** 验证简写字符串与档位枚举映射规则。 */
describe('简写串与逐档特例', () => {
  /** 验证读数字体仅映射已登记档位。 */
  it('读数字体只发射模块局部变量，未知档位不污染平台缺省', () => {
    expect(cardVars({ digitFont: 'ds-digital' })).toEqual({
      '--card-digit-font': 'var(--font-family-ds-digital)',
    })
    expect(cardVars({ digitFont: 'harmony' })).toEqual({
      '--card-digit-font': 'var(--font-family-harmony)',
    })
    expect(cardVars({ digitFont: 'missing' })).toEqual({})
  })

  /** 验证呼吸描边输出完整动画简写并支持自定义周期。 */
  it('呼吸描边注入完整 animation 简写串，缺周期时用平台现值', () => {
    expect(cardVars({ borderPulse: true })['--card-anim']).toBe(
      'dt-card-breathe 6s ease-in-out infinite',
    )
    expect(cardVars({ borderPulse: true, borderPulseDuration: 3 })).toEqual({
      '--card-anim': 'dt-card-breathe 3s ease-in-out infinite',
      '--card-pulse-dur': '3s',
    })
  })

  /** 验证标题脉动输出关键帧名称变量。 */
  it('标题脉动注入的是纯 keyframes 名，时长是另一个独立变量', () => {
    expect(cardVars({ titlePulse: true })).toEqual({
      '--card-title-anim': 'dt-title-pulse',
      '--card-title-text-anim': 'dt-title-glow-pulse',
    })
  })

  /** 验证描边边数映射为对应边框宽度简写。 */
  it('描边边数映射成 border-width 简写，缺省的四边不进表也就不注入', () => {
    expect(cardVars({ borderSide: 'top' })).toEqual({
      '--card-border-side': '1px 0 0',
    })
    expect(cardVars({ borderSide: 'all' })).toEqual({})
  })

  /** 验证标题内边距输出三值简写字符串。 */
  it('标题内边距是上左右下三值简写', () => {
    expect(cardVars({ titlePadding: [10, 12, 8] })).toEqual({
      '--card-title-pad': '10px 12px 8px',
    })
  })

  /** 验证不完整的标题内边距数组被忽略。 */
  it('内边距缺一格就整条放弃，不产出半截非法的 padding', () => {
    expect(cardVars({ titlePadding: [10, 12] })).toEqual({})
    expect(cardVars({ titlePadding: [10, null, 8] })).toEqual({})
  })

  /** 验证标题纵向对齐仅在非默认档位输出变量。 */
  it('纵向对齐只有贴底一档要动，居中就是平台现值', () => {
    expect(cardVars({ titleAlign: 'bottom' })).toEqual({
      '--card-title-align': 'flex-end',
    })
    expect(cardVars({ titleAlign: 'center' })).toEqual({})
  })

  /** 验证标题装饰带不同档位输出对应控制变量。 */
  it('装饰带两档都让出余量，细线档只把斜纹层打成透明', () => {
    expect(cardVars({ titleRule: 'hatch' })).toEqual({
      '--card-title-rule-display': 'block',
      '--card-title-text-flex': '0 1 auto',
    })
    expect(cardVars({ titleRule: 'line' })['--card-title-rule-hatch']).toBe(
      'transparent',
    )
  })

  /** 验证背景模糊值在正数时输出函数串、非正时输出 none。 */
  it('毛玻璃包成完整函数串，≤0 显式落成 none 而不是 blur(0px)', () => {
    expect(cardVars({ backdropBlur: 9.6 })).toEqual({
      '--card-backdrop-blur': 'blur(9.6px)',
    })
    expect(cardVars({ backdropBlur: 0 })).toEqual({
      '--card-backdrop-blur': 'none',
    })
  })

  /** 验证悬停上浮仅在正值时启用过渡时长变量。 */
  it('配了悬停上浮才打开位移过渡，上浮 0 时不打开', () => {
    expect(cardVars({ hoverLift: 4 })).toEqual({
      '--card-hover-lift': '4px',
      '--card-hover-lift-dur': '0.3s',
    })
    expect(cardVars({ hoverLift: 0 })).toEqual({ '--card-hover-lift': '0px' })
  })

  /** 验证颜色与字重值原样透传为样式变量。 */
  it('颜色与字重原样透传，含 var(--token) 写法', () => {
    expect(
      cardVars({
        titleBarColor: 'var(--accent-primary)',
        titleFontWeight: 400,
      }),
    ).toEqual({
      '--card-title-bar': 'var(--accent-primary)',
      '--card-title-weight': '400',
    })
  })
})

/** 验证卡片修饰类生成与归一化规则。 */
describe('修饰类', () => {
  /** 验证未设置边框样式时不附加边框修饰类。 */
  it('边框样式未设置就不写类，观感完全交给基类', () => {
    expect(cardChromeClasses({ borderStyle: '' })).toEqual(['dt-corners'])
  })

  /** 验证合法边框样式生成对应类且非法值回退实线。 */
  it('登记过的样式写成类，白名单外的脏值回退标准细线', () => {
    expect(cardChromeClasses({ borderStyle: 'dashed' })).toEqual([
      'dt-corners',
      'dt-card-border--dashed',
    ])
    expect(cardChromeClasses({ borderStyle: 'wobble' })).toEqual([
      'dt-corners',
      'dt-card-border--solid',
    ])
  })

  /** 验证无边框档位不添加边框类并被识别为无框。 */
  it('无边框档不写边框类，那一档是整个卡片框退场', () => {
    expect(cardChromeClasses({ borderStyle: 'none' })).toEqual(['dt-corners'])
    expect(isChromeFrameless({ borderStyle: 'none' })).toBe(true)
    expect(isChromeFrameless({})).toBe(false)
  })

  /** 验证角标形状与悬停辉光按合法取值附加修饰类。 */
  it('角标形状与悬停辉光走类，取值不对就不写', () => {
    expect(cardChromeClasses({ cornerStyle: 'dot', hoverGlow: true })).toEqual([
      'dt-corners',
      'dt-corners--dot',
      'dt-module--hover-glow',
    ])
    expect(cardChromeClasses({ cornerStyle: 'bracket', hoverGlow: 1 })).toEqual(
      ['dt-corners', 'dt-corners--bracket'],
    )
  })

  /** 验证默认角标档位与非法值均不附加角标修饰类。 */
  it('缺省档与白名单外的脏值都不挂角标修饰类', () => {
    expect(cardChromeClasses({ cornerStyle: 'halo' })).toEqual(['dt-corners'])
    expect(cardChromeClasses({ cornerStyle: 7 })).toEqual(['dt-corners'])
  })

  /** 验证边框样式选项表与归一化结果一致。 */
  it('边框样式选项表与归一化白名单同源', () => {
    for (const option of CARD_BORDER_STYLE_OPTIONS) {
      expect(normalizeCardBorderStyle(option.value)).toBe(option.value)
    }
    expect(normalizeCardBorderStyle(undefined)).toBe('solid')
    expect(normalizeCardBorderStyle(7)).toBe('solid')
  })
})

/** 验证大屏级与模块级外观配置的合并规则。 */
describe('两级合并', () => {
  /** 验证模块级配置覆盖大屏级同名键并保留其余键。 */
  it('模块级同键盖大屏级，不同键各自保留', () => {
    expect(mergeCardChrome({ radius: 4, bg: 'a' }, { radius: 12 })).toEqual({
      radius: 12,
      bg: 'a',
    })
  })

  /** 验证非对象脏值被视为空配置而不影响另一级。 */
  it('非对象的脏值当空袋子，不炸也不吞掉另一级', () => {
    expect(mergeCardChrome(null, { radius: 4 })).toEqual({ radius: 4 })
    expect(mergeCardChrome([1], 'x')).toEqual({})
  })
})

/** 验证整格卡片外观最终解析结果。 */
describe('整格结论', () => {
  /** 验证未配置任何外观键时不产出内联样式。 */
  it('没配任何键时 style 是 undefined，一个变量都不注入', () => {
    expect(resolveCardChrome(null, null, true)).toEqual({
      isFramed: true,
      style: undefined,
      classes: ['dt-corners'],
      overlay: [],
    })
  })

  /** 验证裸渲染模块不套框但保留计算出的变量。 */
  it('裸渲染模块不套框也不贴修饰类，变量照常算给模块自己用', () => {
    const bare = resolveCardChrome({ hoverGlow: true, radius: 4 }, null, false)
    expect(bare.isFramed).toBe(false)
    expect(bare.classes).toEqual([])
    expect(bare.style).toEqual({ '--card-radius': '4px' })
  })

  /** 验证未显式配置边框样式的裸模块不生成描边浮层。 */
  it('裸模块没配边框样式就不画描边浮层', () => {
    expect(resolveCardChrome({ radius: 4 }, null, false).overlay).toEqual([])
    expect(
      resolveCardChrome({ borderStyle: 'none' }, null, false).overlay,
    ).toEqual([])
  })

  /** 验证显式配置边框样式的裸模块生成描边与角标浮层类。 */
  it('裸模块配了边框样式就挂一层描边浮层，四角跟着来', () => {
    expect(
      resolveCardChrome({ borderStyle: 'glow' }, null, false).overlay,
    ).toEqual(['dt-module__border', 'dt-card-border--glow', 'dt-corners'])
    expect(
      resolveCardChrome(
        { borderStyle: 'glow', cornerStyle: 'dot' },
        null,
        false,
      ).overlay,
    ).toEqual([
      'dt-module__border',
      'dt-card-border--glow',
      'dt-corners',
      'dt-corners--dot',
    ])
  })

  /** 验证关闭统一外观的模块不套框也不生成描边浮层。 */
  it('清单退出统一外观的模块两条路都不走', () => {
    const off = resolveCardChrome({ borderStyle: 'glow' }, null, false, false)
    expect(off.overlay).toEqual([])
    expect(resolveCardChrome({}, null, true, false).isFramed).toBe(false)
  })

  /** 验证无边框档位关闭卡片框标记。 */
  it('无边框档去掉卡片框', () => {
    expect(
      resolveCardChrome({ borderStyle: 'none' }, null, true).isFramed,
    ).toBe(false)
  })
})
