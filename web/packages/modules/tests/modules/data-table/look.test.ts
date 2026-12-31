/**
 * @fileoverview 验证数据表格形态层及样式表中的列宽模板与变量名契约。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  DTB_VAR_NAMES,
  NAME_HEADER_DEFAULT,
  readTableLook,
} from '../../../src/modules/data-table/look'

// 表格变体样式文件路径
const STYLE_FILE = join(
  process.cwd(),
  'packages',
  'modules',
  'src',
  'modules',
  'data-table',
  '_variants.scss',
)

/** 读取并移除行注释后的样式表源码。 */
function styleSource(): string {
  return readFileSync(STYLE_FILE, 'utf8').replace(/\/\/[^\n]*/g, '')
}

// 匹配包含列宽模板声明的样式规则
const COLUMNS_RULE =
  /(?<selectors>(?:\.[\w-]+,\s*)*\.[\w-]+)\s*\{(?<body>[^}]*grid-template-columns[^}]*)\}/g

/** 校验表头与数据行共享同一份列宽模板规则。 */
describe('列宽模板：表头与数据行只有一份', () => {
  /** 校验样式表中列宽属性仅声明一次。 */
  it('整份样式表里 grid-template-columns 只出现一次', () => {
    const source = styleSource()

    expect(source.split('grid-template-columns')).toHaveLength(2)
  })

  /** 校验唯一列宽规则同时覆盖表头与数据行选择器。 */
  it('那唯一一条规则同时管着表头与数据行', () => {
    const [match] = [...styleSource().matchAll(COLUMNS_RULE)]
    const selectors = (match?.groups?.selectors ?? '')
      .split(',')
      .map((item) => item.trim())

    expect(selectors).toContain('.dtb-head')
    expect(selectors).toContain('.dtb-row')
  })

  /** 校验列宽规则统一读取共享 CSS 变量。 */
  it('两边读的是同一个变量，不是各拼一份字面量', () => {
    const [match] = [...styleSource().matchAll(COLUMNS_RULE)]
    const declaration = /grid-template-columns:\s*(?<value>[^;]+);/.exec(
      match?.groups?.body ?? '',
    )

    expect(declaration?.groups?.value).toContain('var(--dtb-cols-tpl')
  })
})

/** 校验脚本与样式表中的自定义属性名称一致。 */
describe('CSS 变量名两侧吻合', () => {
  /** 校验脚本声明的每个变量都在样式表中被引用。 */
  it('联合里的每一个都真被样式表引用了', () => {
    const source = styleSource()
    const unused = DTB_VAR_NAMES.filter((name) => !source.includes(name))

    expect(unused).toEqual([])
  })

  /** 校验样式表引用的每个变量都在脚本名单中声明。 */
  it('样式表引用的每一个都在联合里', () => {
    const referenced = [
      ...styleSource().matchAll(/var\((?<name>--dtb-[\w-]+)/g),
    ]
      .map((match) => match.groups?.name ?? '')
      .filter((name) => !DTB_VAR_NAMES.some((known) => known === name))

    expect([...new Set(referenced)]).toEqual([])
  })

  /** 校验样式表中每次变量引用均提供回落值。 */
  it('每个 var() 都带回落值——不带的那条拼错就整条声明作废', () => {
    const bare = [...styleSource().matchAll(/var\(\s*--dtb-[\w-]+\s*\)/g)].map(
      (match) => match[0],
    )

    expect(bare).toEqual([])
  })
})

/** 校验表格形态配置对应的修饰类生成逻辑。 */
describe('修饰类', () => {
  /** 校验各外观选项映射为对应修饰类。 */
  it('密度、网格线、斑马纹与钉住表头各自挂类', () => {
    const look = readTableLook({
      density: 'loose',
      gridLines: 'both',
      striped: true,
      showHeader: true,
      headerSticky: true,
    })

    expect(look.classes).toEqual([
      'dtb--density-loose',
      'dtb--lines-both',
      'dtb--striped',
      'dtb--sticky',
    ])
  })

  /** 校验非法档位配置回落到默认修饰类。 */
  it('认不出的档位回落缺省，不让脏配置挑走一档语义', () => {
    const look = readTableLook({ density: 'huge', gridLines: 1 })

    expect(look.classes).toContain('dtb--density-normal')
    expect(look.classes).toContain('dtb--lines-horizontal')
  })

  /** 校验关闭斑马纹与固定表头时不生成对应修饰类。 */
  it('斑马纹与钉住表头关掉时对应的类整条不挂', () => {
    const look = readTableLook({ striped: false, headerSticky: false })

    expect(look.classes).not.toContain('dtb--striped')
    expect(look.classes).not.toContain('dtb--sticky')
  })

  /** 校验隐藏表头时不挂载固定表头修饰类。 */
  it('表头不画时钉不钉都不算钉住——类挂在不存在的表头上没有意义', () => {
    const look = readTableLook({ showHeader: false, headerSticky: true })

    expect(look.header.sticky).toBe(false)
    expect(look.classes).not.toContain('dtb--sticky')
  })
})

/** 校验行名列表头文案解析规则。 */
describe('表头文案', () => {
  /** 校验留空或纯空白表头文案回落默认值。 */
  it('留空与一串空格都回落缺省', () => {
    expect(readTableLook({}).header.name).toBe(NAME_HEADER_DEFAULT)
    expect(readTableLook({ nameHeader: '   ' }).header.name).toBe(
      NAME_HEADER_DEFAULT,
    )
  })

  /** 校验显式配置表头文案时原样生效。 */
  it('配了就用配的', () => {
    expect(readTableLook({ nameHeader: '设备' }).header.name).toBe('设备')
  })
})

/** 校验字号与间距等数值参数的边界与输出。 */
describe('数值', () => {
  /** 校验字号配置被钳制到合法区间。 */
  it('字号夹回可配区间：0 字号会让整张表看不见', () => {
    expect(readTableLook({ valueSize: 0 }).nums.valueSize).toBe(8)
    expect(readTableLook({ headSize: 999 }).nums.headSize).toBe(48)
  })

  /** 校验三档密度对应互不相同的行内垂直边距。 */
  it('行高按密度走，三档互不相同', () => {
    const pads = (['compact', 'normal', 'loose'] as const).map(
      (density) => readTableLook({ density }).nums.cellPadY,
    )

    expect(new Set(pads).size).toBe(3)
  })

  /** 校验字号变量与解析后的像素数值一致。 */
  it('变量里的 px 串跟着解析后的数值走', () => {
    const look = readTableLook({ valueSize: 22, nameSize: 15, headSize: 11 })

    expect(look.vars['--dtb-value-size']).toBe('22px')
    expect(look.vars['--dtb-name-size']).toBe('15px')
    expect(look.vars['--dtb-head-size']).toBe('11px')
  })
})

/** 校验读数与行名颜色变量输出契约。 */
describe('读数颜色', () => {
  /** 校验留空读数颜色时不注入对应变量。 */
  it('留空时整条键都不写，样式表的回落才生效', () => {
    expect(readTableLook({}).vars).not.toHaveProperty('--dtb-value-color')
  })

  /** 校验显式配置的读数颜色原样写入变量。 */
  it('配了就原样写下去', () => {
    expect(
      readTableLook({ valueColor: 'var(--accent-primary)' }).vars[
        '--dtb-value-color'
      ],
    ).toBe('var(--accent-primary)')
  })

  /** 校验行名层级映射为对应主题颜色变量。 */
  it('行名层级走主题变量，换肤时跟着走', () => {
    expect(readTableLook({ nameTone: 'title' }).vars['--dtb-name-color']).toBe(
      'var(--text-title)',
    )
  })
})

/** 校验行依据入口采用绝对定位浮层且默认隐藏，不侵占行名宽度。 */
describe('行依据入口样式契约', () => {
  /** 校验行名文本独占列宽且依据按钮按悬停、聚焦与激活态显隐。 */
  it('依据按钮脱离文档流浮层显示，常态隐藏以保留完整行名空间', () => {
    const componentSource = readFileSync(
      join(
        process.cwd(),
        'packages',
        'modules',
        'src',
        'modules',
        'data-table',
        'Component.vue',
      ),
      'utf8',
    )
    const variantsSource = styleSource()
    expect(variantsSource).toContain('.dtb-name-text')
    expect(variantsSource).toContain('text-overflow: ellipsis')
    expect(componentSource).toContain('position: absolute')
    expect(componentSource).toContain('opacity: 0')
    expect(componentSource).toContain('.dtb-row:hover .dtb-evidence')
    expect(componentSource).toContain('.dtb-row:focus-within .dtb-evidence')
    expect(componentSource).toContain('.dtb-row--active .dtb-evidence')
  })
})
