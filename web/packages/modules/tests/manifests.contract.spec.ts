/**
 * @fileoverview 验证内置模块目录结构、清单唯一性、字段消费一致性、组件形态及条件显示与栅格契约。
 */
import type { BindingSpec, ConfigField } from '@dt/contracts'
import { INTERACTION_EVENTS, isChromeKey } from '@dt/contracts'
import {
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_CONFIG_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_BINDING_KEY,
} from '@dt/twin-config'
import {
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
} from '@dt/twin2d'
import { isIconName } from '@dt/ui'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import type { Component } from 'vue'
import { beforeAll, describe, expect, it } from 'vitest'

import { BAR_ITEMS_KEY, BAR_SLOT_KEY } from '../src/modules/bar-chart/bars'
import {
  DAY_SLOT_KEY,
  METRIC_ITEMS_KEY,
} from '../src/modules/calendar-heat/days'
import {
  GAUGE_ITEMS_KEY,
  GAUGE_SLOT_KEY,
} from '../src/modules/gauge-card/gauges'
import {
  DATA_CARD_CELLS_KEY,
  DATA_CARD_PARTS_KEY,
  DATA_CARD_SLOT_KEY,
} from '../src/modules/data-card/cells'
import {
  CELL_SLOT_KEY,
  TABLE_COLUMNS_KEY,
  TABLE_ROWS_KEY,
  TABLE_RULES_KEY,
} from '../src/modules/data-table/cells'
import { CARD_ITEMS_KEY, CARD_SLOT_KEY } from '../src/modules/info-card/cells'
import { FEED_SLOT_KEY } from '../src/modules/info-feed/feed'
import { LIST_ITEMS_KEY, LIST_SLOT_KEY } from '../src/modules/info-list/rows'
import {
  SLICE_ITEMS_KEY,
  SLICE_SLOT_KEY,
} from '../src/modules/pie-chart/slices'
import { AXIS_ITEMS_KEY, AXIS_SLOT_KEY } from '../src/modules/radar-chart/axes'
import {
  SERIES_ITEMS_KEY,
  SERIES_SLOT_KEY,
} from '../src/modules/trend-chart/series'
import { registerBuiltinModules } from '../src/registerBuiltins'
import { __resetModules, listModules } from '../src/registry'
import {
  CONTAINER_CONFIG_KEY,
  SHOW_TITLE_CONFIG_KEY,
} from '../src/shared/container'

const SRC_DIR = join(process.cwd(), 'packages', 'modules', 'src') // 模块包源码根目录
const MODULES_DIR = join(SRC_DIR, 'modules') // 内置模块目录根路径

// 键常量名到实际键字符串映射表
const KEY_CONSTANTS: Record<string, string> = {
  AXIS_ITEMS_KEY,
  AXIS_SLOT_KEY,
  BAR_ITEMS_KEY,
  BAR_SLOT_KEY,
  CARD_ITEMS_KEY,
  DAY_SLOT_KEY,
  METRIC_ITEMS_KEY,
  DATA_CARD_CELLS_KEY,
  DATA_CARD_PARTS_KEY,
  DATA_CARD_SLOT_KEY,
  CARD_SLOT_KEY,
  CELL_SLOT_KEY,
  CONTAINER_CONFIG_KEY,
  FEED_SLOT_KEY,
  GAUGE_ITEMS_KEY,
  GAUGE_SLOT_KEY,
  LIST_ITEMS_KEY,
  LIST_SLOT_KEY,
  SERIES_ITEMS_KEY,
  SERIES_SLOT_KEY,
  SHOW_TITLE_CONFIG_KEY,
  SLICE_ITEMS_KEY,
  SLICE_SLOT_KEY,
  TABLE_COLUMNS_KEY,
  TABLE_ROWS_KEY,
  TABLE_RULES_KEY,
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_ANCHOR_BINDING_KEY,
  TWIN_ANIMATION_BINDING_KEY,
  TWIN_ARROW_BINDING_KEY,
  TWIN_CONFIG_KEY,
  TWIN_FLOW_BINDING_KEY,
  TWIN_MODEL_EFFECT_BINDING_KEY,
  TWIN_PART_EFFECT_BINDING_KEY,
  TWIN_PART_FIELD_BINDING_KEY,
  TWIN_PANEL_BINDING_KEY,
  TWIN_PART_BINDING_KEY,
}

// 匹配 config 或 values 键读取表达式的正则
const ACCESS =
  /(?:[A-Za-z_$][\w$]*\s*\.\s*)?\b(?<bag>config|values)(?:\.(?<dot>[A-Za-z_$][\w$]*)|\[\s*(?:'(?<quoted>[^']+)'|(?<ident>[A-Za-z_$][\w$]*))\s*\])/g

const STATIC_THREE = /from\s*['"]@dt\/three-core/ // 静态依赖 three-core 的匹配正则

// 匹配相对 import 路径的正则
const RELATIVE_IMPORT =
  /from\s+['"](\.[^'"]+)['"]|import\(\s*['"](\.[^'"]+)['"]\s*\)/g

/**
 * 移除源码中的单行与块注释。
 * @param source 待清理的源代码文本
 */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1 ')
}

/**
 * 提取源码中实际读取的指定容器键名集合。
 * @param source 源代码文本
 * @param bag 目标属性容器名
 */
function readKeys(source: string, bag: 'config' | 'values'): string[] {
  const found = new Set<string>()
  for (const match of code(source).matchAll(ACCESS)) {
    const groups = match.groups
    if (groups?.bag !== bag) continue
    const ident = groups.ident
    const key =
      groups.dot ??
      groups.quoted ??
      (ident === undefined
        ? undefined
        : (KEY_CONSTANTS[ident] ?? `未登记的键常量 ${ident}`))
    if (key !== undefined) found.add(key)
  }
  return [...found].sort()
}

/**
 * 列出指定模块目录下除清单外的渲染侧源文件。
 * @param type 模块类型目录名
 */
function moduleFiles(type: string): string[] {
  const dir = join(MODULES_DIR, type)
  return readdirSync(dir)
    .filter((name) => name !== 'manifest.ts')
    .filter((name) => name.endsWith('.ts') || name.endsWith('.vue'))
    .map((name) => join(dir, name))
}

/**
 * 将相对导入路径解析为包内存在的源文件绝对路径。
 * @param spec 相对导入路径说明符
 * @param from 发起导入的文件路径
 */
function resolveImport(spec: string, from: string): string | null {
  const base = resolve(dirname(from), spec)
  for (const candidate of [base, `${base}.ts`, `${base}.vue`]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/**
 * 从种子文件出发收集包内沿相对导入可达的全部源文件。
 * @param seeds 起始源文件路径列表
 */
function reachableFiles(seeds: readonly string[]): string[] {
  const seen = new Set<string>()
  const stack = [...seeds]
  while (stack.length > 0) {
    const file = stack.pop()
    if (file === undefined || seen.has(file)) continue
    seen.add(file)
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(RELATIVE_IMPORT)) {
      const spec = match[1] ?? match[2]
      const target = spec === undefined ? null : resolveImport(spec, file)
      if (target !== null && target.startsWith(SRC_DIR)) stack.push(target)
    }
  }
  return [...seen]
}

/**
 * 汇总一组源文件中读取到的指定容器键名并集。
 * @param files 源文件路径列表
 * @param bag 目标属性容器名
 */
function keysOf(
  files: readonly string[],
  bag: 'config' | 'values',
): Set<string> {
  const found = new Set<string>()
  for (const file of files) {
    for (const key of readKeys(readFileSync(file, 'utf8'), bag)) found.add(key)
  }
  return found
}

/**
 * 找出列表中重复出现的键名。
 * @param keys 待查重的键名列表
 */
function duplicated(keys: readonly string[]): string[] {
  return keys.filter((key, index) => keys.indexOf(key) !== index)
}

/**
 * 递归摊平配置字段及其子字段的完整键路径。
 * @param fields 配置字段定义列表
 */
function schemaKeys(fields: readonly ConfigField[]): string[] {
  return fields.flatMap((field) => [
    field.key,
    ...schemaKeys(field.fields ?? []).map((child) => `${field.key}.${child}`),
    ...schemaKeys(field.itemSchema ?? []).map(
      (child) => `${field.key}.${child}`,
    ),
  ])
}

/**
 * 递归摊平绑定槽及其数组子槽的完整键路径。
 * @param specs 绑定槽定义列表
 */
function bindingKeys(specs: readonly BindingSpec[]): string[] {
  return specs.flatMap((spec) => [
    spec.key,
    ...bindingKeys(spec.arrayFields ?? []).map(
      (child) => `${spec.key}.${child}`,
    ),
  ])
}

/**
 * 提取 Vue 组件声明的有序 props 名称列表。
 * @param component 待检查的 Vue 组件
 */
function propNames(component: Component): string[] {
  const props: unknown = Reflect.get(component, 'props')
  if (Array.isArray(props)) return props.map(String).sort()
  if (typeof props === 'object' && props !== null) {
    return Object.keys(props).sort()
  }
  return []
}

const directories = readdirSync(MODULES_DIR, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()

beforeAll(() => {
  __resetModules()
  registerBuiltinModules()
})

/** 模块目录与注册表类型一一对应契约。 */
describe('一个模块 = 一个目录', () => {
  /** 验证扫描到的内置模块目录集合完整且非空。 */
  it('扫到的目录不是空的，扫描本身没有空转', () => {
    expect(directories).toEqual([
      'action-button',
      'bar-chart',
      'calendar-heat',
      'category-combo-chart',
      'clock',
      'container',
      'data-card',
      'data-table',
      'footer',
      'gauge-card',
      'geo-map',
      'header',
      'image-block',
      'info-card',
      'info-feed',
      'info-list',
      'nav-tabs',
      'pie-chart',
      'radar-chart',
      'report-view',
      'text-block',
      'trend-chart',
      'twin-2d-view',
      'twin-view',
      'wind-compass',
    ])
  })

  /** 验证每个模块目录均同时包含清单文件与渲染组件。 */
  it('每个目录都有清单与渲染组件两个文件', () => {
    const missing = directories.filter(
      (name) =>
        !existsSync(join(MODULES_DIR, name, 'manifest.ts')) ||
        !existsSync(join(MODULES_DIR, name, 'Component.vue')),
    )

    expect(missing).toEqual([])
  })

  /** 验证已注册模块类型集合与目录名完全一致。 */
  it('注册表里的类型与目录名一一对应', () => {
    expect(
      listModules()
        .map((manifest) => manifest.type)
        .sort(),
    ).toEqual(directories)
  })
})

/** 模块清单结构与字段约束契约。 */
describe('清单自身的不变量', () => {
  /** 验证查重辅助函数能够识别重复键。 */
  it('查重本身认得出重复的键', () => {
    expect(duplicated(['a', 'b', 'a'])).toEqual(['a'])
    expect(duplicated(['a', 'b'])).toEqual([])
  })

  /** 验证单个模块内的配置字段键路径唯一。 */
  it('配置字段的键在一个模块里唯一', () => {
    const offenders = listModules().flatMap((manifest) =>
      duplicated(schemaKeys(manifest.configSchema)).map(
        (key) => `${manifest.type}.${key}`,
      ),
    )

    expect(offenders).toEqual([])
  })

  /** 验证内容键均为顶层已声明键且不重复。 */
  it('内容键存在于顶层配置且不重复', () => {
    const offenders = listModules().flatMap((manifest) => {
      const declared = new Set(manifest.configSchema.map((field) => field.key))
      const keys = manifest.contentKeys ?? []
      return [
        ...keys.filter((key) => !declared.has(key)),
        ...duplicated(keys),
      ].map((key) => `${manifest.type}.${key}`)
    })

    expect(offenders).toEqual([])
  })

  /** 验证单个模块内的绑定槽键路径唯一。 */
  it('绑定槽的键在一个模块里唯一', () => {
    const offenders = listModules().flatMap((manifest) =>
      duplicated(bindingKeys(manifest.bindings)).map(
        (key) => `${manifest.type}.${key}`,
      ),
    )

    expect(offenders).toEqual([])
  })

  /** 验证数组绑定槽均声明了行内子槽定义。 */
  it('数组槽都声明了行内子槽', () => {
    const offenders = listModules().flatMap((manifest) =>
      manifest.bindings
        .filter(
          (spec) => spec.isArray === true && spec.arrayFields === undefined,
        )
        .map((spec) => `${manifest.type}.${spec.key}`),
    )

    expect(offenders).toEqual([])
  })

  /** 验证模块图标名均为已注册图标。 */
  it('图标名都在 DtIcon 注册表里', () => {
    const offenders = listModules()
      .filter(
        (manifest) => manifest.icon !== undefined && !isIconName(manifest.icon),
      )
      .map((manifest) => `${manifest.type}:${manifest.icon ?? ''}`)

    expect(offenders).toEqual([])
  })

  /** 验证预览配置与预览值仅包含清单已声明的键。 */
  it('预览只提清单里有的键', () => {
    const offenders = listModules().flatMap((manifest) => {
      const configKeys = new Set(schemaKeys(manifest.configSchema))
      const slotKeys = new Set(bindingKeys(manifest.bindings))
      return [
        ...Object.keys(manifest.preview?.config ?? {}).filter(
          (key) => !configKeys.has(key),
        ),
        ...Object.keys(manifest.preview?.values ?? {}).filter(
          (key) => !slotKeys.has(key),
        ),
      ].map((key) => `${manifest.type}.${key}`)
    })

    expect(offenders).toEqual([])
  })

  /** 验证预览配置不修改容器几何相关键。 */
  it('预览不许改容器几何', () => {
    const geometryKeys = new Set([SHOW_TITLE_CONFIG_KEY, CONTAINER_CONFIG_KEY])
    const offenders = listModules().flatMap((manifest) =>
      Object.keys(manifest.preview?.config ?? {})
        .filter((key) => geometryKeys.has(key))
        .map((key) => `${manifest.type}.${key}`),
    )

    expect(offenders).toEqual([])
  })

  /** 验证声明了内容键的模块其预览配置仅引用内容键。 */
  it('声明了内容键的模块，预览只提内容键', () => {
    const offenders = listModules().flatMap((manifest) => {
      const content = manifest.contentKeys
      if (content === undefined) return []
      return Object.keys(manifest.preview?.config ?? {})
        .filter((key) => !content.includes(key))
        .map((key) => `${manifest.type}.${key}`)
    })

    expect(offenders).toEqual([])
  })

  /** 验证子编辑器接管的配置键均声明在内容键列表中。 */
  it('子编辑器接管的配置一定声明为内容', () => {
    const offenders = listModules()
      .filter((manifest) => manifest.subEditor !== undefined)
      .filter(
        (manifest) =>
          !new Set(manifest.contentKeys ?? []).has(
            manifest.subEditor?.configKey ?? '',
          ),
      )
      .map((manifest) => manifest.type)

    expect(offenders).toEqual([])
  })

  /** 验证容器模块的内容区几何配置键声明为内容键。 */
  it('容器的内容区几何一定声明为内容', () => {
    const offenders = listModules()
      .filter((manifest) => manifest.isContainer === true)
      .filter((manifest) =>
        manifest.configSchema.some(
          (field) =>
            field.key === CONTAINER_CONFIG_KEY &&
            !new Set(manifest.contentKeys ?? []).has(CONTAINER_CONFIG_KEY),
        ),
      )
      .map((manifest) => manifest.type)

    expect(offenders).toEqual([])
  })
})

/** 清单声明键与源码实际读取键的一致性契约。 */
describe('声明的键与渲染侧真正读的键', () => {
  /** 验证每个模块均扫描到源文件及至少一个配置键读取。 */
  it('扫描本身没有空转——每个模块都扫到了源文件，也扫出了键', () => {
    const scans = listModules().map((manifest) => ({
      type: manifest.type,
      files: moduleFiles(manifest.type).length,
      keys: keysOf(reachableFiles(moduleFiles(manifest.type)), 'config').size,
    }))

    expect(scans.filter((item) => item.files === 0)).toEqual([])
    expect(scans.filter((item) => item.keys === 0)).toEqual([])
  })

  /** 验证不存在清单已声明但可达源码未读取的配置字段。 */
  it('没有声明了却没人读的死字段', () => {
    const dead = listModules().flatMap((manifest) => {
      const read = keysOf(reachableFiles(moduleFiles(manifest.type)), 'config')
      return manifest.configSchema
        .filter((field) => !read.has(field.key))
        .map((field) => `${manifest.type}.${field.key}`)
    })

    expect(dead).toEqual([])
  })

  /** 验证不存在源码读取但清单未声明的配置键。 */
  it('没有读了却没声明的暗键', () => {
    const dark = listModules().flatMap((manifest) => {
      const declared = new Set(manifest.configSchema.map((field) => field.key))
      return [...keysOf(moduleFiles(manifest.type), 'config')]
        .filter((key) => !declared.has(key))
        .map((key) => `${manifest.type}.${key}`)
    })

    expect(dark).toEqual([])
  })

  /** 验证清单声明的绑定槽键与源码读取键完全一致。 */
  it('绑定槽键两侧逐一对上', () => {
    const drift = listModules().map((manifest) => ({
      type: manifest.type,
      declared: manifest.bindings.map((spec) => spec.key).sort(),
      read: [...keysOf(moduleFiles(manifest.type), 'values')].sort(),
    }))

    expect(drift.map((item) => item.read)).toEqual(
      drift.map((item) => item.declared),
    )
  })

  /** 验证扫描器支持点号、字符串下标与常量键三种读取形式。 */
  it('扫描器认得点号、字符串与常量三种取法', () => {
    const source = [
      'readText(props.config.title)',
      "readBoolean(props.config['showTitle'])",
      'stitch(props.values[TWIN_ANCHOR_BINDING_KEY])',
      'stitch(props.values[TWIN_PART_EFFECT_BINDING_KEY])',
    ].join('\n')

    expect(readKeys(source, 'config')).toEqual(['showTitle', 'title'])
    expect(readKeys(source, 'values')).toEqual([
      'anchorValues',
      'partEffectValues',
    ])
  })

  /** 验证扫描器支持裸变量与上下文属性形式的键读取。 */
  it('扫描器也认得裸的与包在上下文里的取法', () => {
    const source = [
      'readText(config.unit)',
      'readBoolean(opts.config.smooth)',
    ].join('\n')

    expect(readKeys(source, 'config')).toEqual(['smooth', 'unit'])
  })

  /** 验证扫描器忽略注释中出现的键名文本。 */
  it('扫描器不把注释里提到的键算成消费', () => {
    const source = [
      '// 说明：config.ghost 只是一句散文',
      'readText(config.unit)',
    ].join('\n')

    expect(readKeys(source, 'config')).toEqual(['unit'])
  })

  /** 验证扫描器遇到未登记键常量时显式报告。 */
  it('扫描器遇到没登记的键常量会报出来而不是当没看见', () => {
    expect(readKeys('props.config[SOME_UNKNOWN_KEY]', 'config')).toEqual([
      '未登记的键常量 SOME_UNKNOWN_KEY',
    ])
  })
})

/** 渲染组件属性签名与异步依赖契约。 */
describe('渲染组件的形状', () => {
  /** 验证所有模块渲染组件的 props 仅包含固定三项。 */
  it('props 就是固定三件套，没有第四个', async () => {
    const shapes = await Promise.all(
      listModules().map(async (manifest) => {
        const loaded = await manifest.component()
        return { type: manifest.type, props: propNames(loaded.default) }
      }),
    )

    expect(shapes.map((item) => item.props)).toEqual(
      shapes.map(() => ['config', 'meta', 'values']),
    )
  })

  /** 验证所有模块组件均未静态导入 three-core。 */
  it('没有一个组件静态依赖 three', () => {
    const offenders = directories.filter(
      (name) =>
        STATIC_THREE.exec(
          readFileSync(join(MODULES_DIR, name, 'Component.vue'), 'utf8'),
        ) !== null,
    )

    expect(offenders).toEqual([])
  })
})

/** 外壳适配与交互事件声明契约。 */
describe('壳适配声明的不变量', () => {
  /** 验证不支持的外壳键均属合法词汇且不重复。 */
  it('unsupportedChromeKeys 只登记 CHROME_KEYS 里的键，且不重复', () => {
    const offenders = listModules().flatMap((manifest) => {
      const keys = manifest.unsupportedChromeKeys ?? []
      const stray = keys.filter((key) => !isChromeKey(key))
      const duplicated = keys.length !== new Set(keys).size
      return stray.length > 0 || duplicated
        ? [`${manifest.type}: ${stray.join(',') || '重复键'}`]
        : []
    })

    expect(offenders).toEqual([])
  })

  /** 验证交互事件列表仅包含契约事件名且不重复。 */
  it('interactionEvents 只登记契约里的事件名，且不重复', () => {
    const known = new Set<string>(INTERACTION_EVENTS)
    const offenders = listModules().flatMap((manifest) => {
      const events = manifest.interactionEvents ?? []
      const stray = events.filter((event) => !known.has(event))
      const duplicated = events.length !== new Set(events).size
      return stray.length > 0 || duplicated
        ? [`${manifest.type}: ${stray.join(',') || '重复事件'}`]
        : []
    })

    expect(offenders).toEqual([])
  })
})

// 默认占据整行的宽控件字段类型集合
const WIDE_FIELD_TYPES = new Set<ConfigField['type']>([
  'array',
  'object',
  'textarea',
  'image',
  'json',
  'font',
  'style',
  'dashboard-ref',
  'report-template',
])

/** 配置字段条件显示与栅格宽度声明契约。 */
describe('条件显示与栅格的不变量', () => {
  /** 验证条件显示引用的目标键均存在于对应作用域中。 */
  it('when 指向的键在声明的作用域中存在', () => {
    const offenders = listModules().flatMap((manifest) =>
      danglingConditions(manifest.configSchema).map(
        (text) => `${manifest.type}.${text}`,
      ),
    )

    expect(offenders).toEqual([])
  })

  /** 验证条件显示的允许值均存在于控制字段的选项列表中。 */
  it('when 判的取值都在控制字段的 options 名单里', () => {
    const offenders = listModules().flatMap((manifest) =>
      strayConditionValues(manifest.configSchema).map(
        (text) => `${manifest.type}.${text}`,
      ),
    )

    expect(offenders).toEqual([])
  })

  /** 验证所有紧凑控件字段均显式声明 span。 */
  it('紧凑控件都显式声明了 span', () => {
    const offenders = listModules().flatMap((manifest) =>
      manifest.configSchema
        .filter(
          (field) =>
            !WIDE_FIELD_TYPES.has(field.type) && field.span === undefined,
        )
        .map((field) => `${manifest.type}.${field.key}(${field.type})`),
    )

    expect(offenders).toEqual([])
  })
})

/**
 * 递归检查配置字段条件引用的目标键是否存在。
 * @param fields 当前作用域的配置字段列表
 * @param root 根作用域配置字段列表
 */
function danglingConditions(
  fields: readonly ConfigField[],
  root = fields,
): string[] {
  const out: string[] = []
  for (const field of fields) {
    const scope = field.when?.scope === 'root' ? root : fields
    if (
      field.when !== undefined &&
      !scope.some((item) => item.key === field.when?.key)
    ) {
      out.push(`${field.key} → ${field.when.key}`)
    }
    out.push(...danglingConditions(field.fields ?? [], root))
    out.push(...danglingConditions(field.itemSchema ?? [], root))
  }
  return out
}

/**
 * 检查单个字段的条件取值是否均落在控制字段的可选项内。
 * @param field 待检查的配置字段
 * @param scope 控制字段所在的作用域列表
 */
function conditionOffenders(
  field: ConfigField,
  scope: readonly ConfigField[],
): string[] {
  const condition = field.when
  if (!condition) return []
  const options = scope.find((item) => item.key === condition.key)?.options
  if (!options) return []
  const allowed = new Set(options.map((option) => option.value))
  const stray = condition.in.filter((value) => !allowed.has(value))
  return stray.length
    ? [`${field.key} → ${condition.key} in ${stray.join(',')}`]
    : []
}

/**
 * 递归检查配置字段条件取值是否属于对应作用域控制字段的选项集。
 * @param fields 当前作用域的配置字段列表
 * @param root 根作用域配置字段列表
 */
function strayConditionValues(
  fields: readonly ConfigField[],
  root = fields,
): string[] {
  const out: string[] = []
  for (const field of fields) {
    out.push(
      ...conditionOffenders(
        field,
        field.when?.scope === 'root' ? root : fields,
      ),
    )
    out.push(...strayConditionValues(field.fields ?? [], root))
    out.push(...strayConditionValues(field.itemSchema ?? [], root))
  }
  return out
}
