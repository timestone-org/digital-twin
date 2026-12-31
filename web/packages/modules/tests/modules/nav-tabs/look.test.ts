/**
 * @fileoverview 验证 nav-tabs 外观模型的选项解析、范围夹紧、变量按需注入与样式表变量名双向一致。
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  TABS_VAR_NAMES,
  readTabsSpec,
  type TabsVars,
} from '../../../src/modules/nav-tabs/look'

// nav-tabs 模块源码目录路径
const MODULE_DIR = join(
  process.cwd(),
  'packages',
  'modules',
  'src',
  'modules',
  'nav-tabs',
)

const STYLE_BLOCK = /<style[^>]*>([\s\S]*?)<\/style>/g // 匹配 Vue style 块
const VAR_REFERENCE = /var\(\s*(--tab-[a-z0-9-]+)/g // 匹配变量引用
const VAR_DECLARATION = /(--tab-[a-z0-9-]+)\s*:/g // 匹配局部声明变量

/** 收集模块目录下的全部样式源码文本。 */
function styleSources(): string[] {
  return readdirSync(MODULE_DIR)
    .filter((name) => name.endsWith('.scss') || name.endsWith('.vue'))
    .flatMap((name) => {
      const text = readFileSync(join(MODULE_DIR, name), 'utf8')
      if (name.endsWith('.scss')) return [text]
      return [...text.matchAll(STYLE_BLOCK)].map((match) => match[1] ?? '')
    })
}

/**
 * 提取全部样式源码中匹配正则的首个捕获组名称并排序去重。
 * @param pattern 用于提取变量名的正则表达式
 */
function namesMatching(pattern: RegExp): string[] {
  const found = new Set<string>()
  for (const source of styleSources()) {
    for (const match of source.matchAll(pattern)) {
      const name = match[1]
      if (name !== undefined) found.add(name)
    }
  }
  return [...found].sort()
}

/** 提取样式表中引用的页签 CSS 变量名。 */
function referencedVars(): string[] {
  return namesMatching(VAR_REFERENCE)
}

/** 提取样式表内局部声明的页签 CSS 变量名。 */
function localVars(): string[] {
  return namesMatching(VAR_DECLARATION)
}

/**
 * 根据配置提取生成的 CSS 变量映射。
 * @param config 页签外观配置项
 */
function varsOf(config: Record<string, unknown>): TabsVars {
  return readTabsSpec(config).vars
}

/**
 * 根据配置提取生成的修饰类名列表。
 * @param config 页签外观配置项
 */
function classesOf(config: Record<string, unknown>): string[] {
  return readTabsSpec(config).classes
}

// 三项默认页签测试数据
const THREE_TABS = [
  { label: '总览', emitValue: 'overview' },
  { label: '能耗', emitValue: 'energy' },
  { label: '设备', emitValue: 'device' },
]

/** 验证页签条目配置解析与非法值回落。 */
describe('页签的读取', () => {
  /** 验证单条配置映射为文案、图标、联动值与禁用状态。 */
  it('一行配置读成一格：文案、图标、联动值与禁用各归各的', () => {
    const [first] = readTabsSpec({
      items: [
        { label: ' 总览 ', emitValue: ' overview ', icon: 'gauge' },
        { label: '能耗', disabled: true },
      ],
    }).items

    expect(first).toMatchObject({
      label: ' 总览 ',
      icon: 'gauge',
      emitValue: 'overview',
      isDisabled: false,
    })
  })

  /** 验证空白文案生成带序号的占位标签。 */
  it('没写文案的格给一个带序号的占位，空轨道看着像模块坏了', () => {
    const spec = readTabsSpec({ items: [{}, { label: '   ' }] })

    expect(spec.items.map((tab) => tab.label)).toEqual(['页签 1', '页签 2'])
  })

  /** 验证未登记图标名回落为空字符串。 */
  it('名单外的图标名回落成「不画图标」——DtIcon 遇到没登记的名字只是空着', () => {
    const spec = readTabsSpec({ items: [{ icon: 'no-such-icon' }] })

    expect(spec.items[0]?.icon).toBe('')
  })

  /** 验证仅布尔值 true 启用禁用状态。 */
  it('禁用只认真正的 true：配置里存了字符串不算', () => {
    const spec = readTabsSpec({ items: [{ disabled: 'true' }] })

    expect(spec.items[0]?.isDisabled).toBe(false)
  })

  /** 验证非数组 items 配置收窄为空数组。 */
  it('不是数组的 items 收成空表，而不是让整块渲染炸掉', () => {
    expect(readTabsSpec({ items: '总览,能耗' }).items).toEqual([])
  })
})

/** 验证默认选中索引从 1 基转换并夹在合法范围。 */
describe('默认选中', () => {
  /** 验证 1 基默认选中配置转换为 0 基数组下标。 */
  it('1 基的人类计数落成 0 基下标', () => {
    expect(readTabsSpec({ items: THREE_TABS, activeIndex: 2 }).activeAt).toBe(1)
  })

  /** 验证越界默认选中下标被夹到首尾有效范围内。 */
  it('超出格数就夹到最后一格，否则整条轨道没有任何一格是亮的', () => {
    expect(readTabsSpec({ items: THREE_TABS, activeIndex: 9 }).activeAt).toBe(2)
    expect(readTabsSpec({ items: THREE_TABS, activeIndex: 0 }).activeAt).toBe(0)
  })

  /** 验证空页签列表下默认选中下标返回 0。 */
  it('一格都没有时是 0，不会算出负下标', () => {
    expect(readTabsSpec({ items: [], activeIndex: 3 }).activeAt).toBe(0)
  })
})

/** 验证尺寸、圆角、切角与图标大小的边界计算。 */
describe('数值一律夹回清单声明的范围', () => {
  /** 验证负数与超界尺寸参数夹回允许上下限。 */
  it('负字号与超界内边距都夹回去——整条声明被丢掉的话轨道会消失', () => {
    const vars = varsOf({ fontSize: -8, itemPaddingX: 999, trackPadding: -3 })

    expect(vars['--tab-font-size']).toBe('8px')
    expect(vars['--tab-px']).toBe('64px')
    expect(vars['--tab-pad']).toBe('0px')
  })

  /** 验证胶囊与直角轮廓档对应的圆角变量取值。 */
  it('胶囊档的圆角比任何高度都大，直角档是 0', () => {
    expect(varsOf({ shape: 'pill' })['--tab-item-radius']).toBe('999px')
    expect(varsOf({ shape: 'sharp' })['--tab-item-radius']).toBe('0px')
  })

  /** 验证切角档输出切角变量并将圆角变量置零。 */
  it('切角档把那个数放进切角变量，圆角归零', () => {
    const vars = varsOf({ shape: 'cut', itemRadius: 12 })

    expect(vars['--tab-cut']).toBe('12px')
    expect(vars['--tab-item-radius']).toBe('0px')
  })

  /** 验证图标字号为 0 时随正文字号派生，否则使用显式值。 */
  it('图标字号配 0 = 跟着字号走，配了就用配的', () => {
    expect(readTabsSpec({ fontSize: 20 }).iconSize).toBe(22)
    expect(readTabsSpec({ fontSize: 20, iconSize: 30 }).iconSize).toBe(30)
  })
})

/** 验证语义色映射及可选颜色字重变量的按需注入。 */
describe('颜色与「没配就不注入」', () => {
  /** 验证语义色映射到主题变量且预警档使用反色前景。 */
  it('语义色只取主题变量，换肤时整屏页签跟着走', () => {
    expect(varsOf({ tone: 'success' })['--tab-accent']).toBe(
      'var(--state-success)',
    )
    expect(varsOf({ tone: 'warning' })['--tab-on']).toBe('var(--text-inverse)')
  })

  /** 验证自定义色调留空回落主题强调色，填写时使用裁剪值。 */
  it('自定义档留空回落主题强调色，填了就用填的', () => {
    expect(varsOf({ tone: 'custom' })['--tab-accent']).toBe(
      'var(--accent-primary)',
    )
    expect(varsOf({ tone: 'custom', accent: ' #0af ' })['--tab-accent']).toBe(
      '#0af',
    )
  })

  /** 验证未配置的可选覆盖变量不输出到变量映射。 */
  it('四个「留空 = 跟风格自动」的键没配就不注入，注入了就回落不到风格缺省', () => {
    const bare = varsOf({})

    expect(bare['--tab-text']).toBeUndefined()
    expect(bare['--tab-active-text']).toBeUndefined()
    expect(bare['--tab-track']).toBeUndefined()
    expect(bare['--tab-active-weight']).toBeUndefined()
  })

  /** 验证选中字重为 0 时不输出字重覆盖变量。 */
  it('选中字重配 0 就是「与未选中同一个字重」，不注入变量', () => {
    expect(
      varsOf({ activeFontWeight: 0 })['--tab-active-weight'],
    ).toBeUndefined()
    expect(varsOf({ activeFontWeight: 700 })['--tab-active-weight']).toBe('700')
  })

  /** 验证辉光关闭时不注入辉光半径变量。 */
  it('辉光关着就不注入半径，开着才有', () => {
    expect(varsOf({ glow: false })['--tab-glow']).toBeUndefined()
    expect(varsOf({ glow: true, glowRadius: 20 })['--tab-glow']).toBe('20px')
  })
})

/** 验证风格、轮廓、开关状态对应的修饰类名生成。 */
describe('类名', () => {
  /** 验证轮廓类名使用 shape- 前缀避免与风格类冲突。 */
  it('轮廓类名带 shape- 前缀：胶囊轮廓与实心风格否则会撞成同一个类', () => {
    const classes = classesOf({ variant: 'solid', shape: 'pill' })

    expect(classes).toContain('dt-tabs--solid')
    expect(classes).toContain('dt-tabs--shape-pill')
  })

  /** 验证非法风格或悬停取值回落默认档位类名。 */
  it('名单外的取值一律回落缺省档，不会拼出一个样式表里没有的类', () => {
    const classes = classesOf({ variant: 'nope', hover: 'nope' })

    expect(classes).toContain('dt-tabs--track')
    expect(classes).toContain('dt-tabs--hover-tint')
  })

  /** 验证等分、分隔线与辉光开关对应的默认修饰类名。 */
  it('等分出厂就开，分隔线与辉光出厂关着', () => {
    expect(classesOf({})).toContain('dt-tabs--stretch')
    expect(classesOf({ stretch: false })).not.toContain('dt-tabs--stretch')
    expect(classesOf({})).not.toContain('dt-tabs--divider')
    expect(classesOf({})).not.toContain('dt-tabs--glow')
  })

  /** 验证充满模块尺寸模式输出 fill 修饰类。 */
  it('充满模块那一档才给 fill', () => {
    expect(classesOf({})).toContain('dt-tabs--fill')
    expect(classesOf({ sizing: 'auto' })).not.toContain('dt-tabs--fill')
  })
})

/** 验证宿主容器对齐样式生成规则。 */
describe('外层排布', () => {
  /** 验证充满模块模式使用默认拉伸布局。 */
  it('充满模块时不参与对齐——轨道就是那个矩形本身', () => {
    expect(readTabsSpec({}).hostStyle).toEqual({
      justifyContent: 'flex-start',
      alignItems: 'stretch',
    })
  })

  /** 验证自适应尺寸模式按水平与垂直对齐配置输出。 */
  it('按内容尺寸时按两个方向各自落位', () => {
    expect(
      readTabsSpec({ sizing: 'auto', align: 'right', vAlign: 'top' }).hostStyle,
    ).toEqual({ justifyContent: 'flex-end', alignItems: 'flex-start' })
  })
})

/** 验证页签 CSS 变量名集合与样式表引用双向一致。 */
describe('变量名与样式表双向吻合', () => {
  /** 验证样式源扫描能够读取文件并提取变量引用。 */
  it('扫描本身没有空转——样式源扫到了，也真扫出了变量', () => {
    expect(styleSources().length).toBeGreaterThan(1)
    expect(referencedVars().length).toBeGreaterThan(0)
  })

  /** 验证全部声明变量名均在样式表中被引用。 */
  it('声明的每个变量名都在样式表里被引用过', () => {
    const referenced = new Set(referencedVars())

    expect(TABS_VAR_NAMES.filter((name) => !referenced.has(name))).toEqual([])
  })

  /** 验证样式表中引用的全部变量名均由 look 注入。 */
  it('样式表里引用的每个变量名都由 look 注入，没有第二个来源', () => {
    const known = new Set<string>(TABS_VAR_NAMES)

    expect(referencedVars().filter((name) => !known.has(name))).toEqual([])
    expect(localVars()).toEqual([])
  })

  /** 验证所有非可选变量均出现在默认输出变量映射中。 */
  it('不带条件的那批变量真的全都摊在 vars 里，没有只声明不注入的', () => {
    const optional = new Set([
      '--tab-text',
      '--tab-active-text',
      '--tab-track',
      '--tab-active-weight',
      '--tab-glow',
    ])
    const vars = varsOf({})

    expect(
      TABS_VAR_NAMES.filter(
        (name) => !optional.has(name) && vars[name] === undefined,
      ),
    ).toEqual([])
  })
})
