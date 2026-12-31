/**
 * @fileoverview 校验 `@dt/twin2d` 渲染组件模板传入的子组件 prop 名称合法且必填项完整。
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const RENDER_DIR = join(process.cwd(), 'packages', 'twin2d', 'src', 'render') // 渲染组件源码目录
const MIN_COMPONENTS = 7 // 渲染组件数量下限阈值

const DEFINE_PROPS = /defineProps<\{([\s\S]*?)\}>/ // 匹配 defineProps 泛型声明体
const PROP_LINE = /^\s*([A-Za-z_$][\w$]*)(\?)?\s*:/ // 匹配单个 prop 声明行
const CHILD_TAG = /<(Twin2d[A-Za-z0-9]*)\b([^>]*)>/g // 匹配同族子组件调用标签
const ATTRIBUTE = /([:@#.]?[A-Za-z][\w:.-]*)(?:\s*=\s*("[^"]*"|'[^']*'|\S+))?/g // 匹配标签属性片段
const DIRECTIVE_PREFIXES = ['@', '#', '.', 'v-'] as const // 非 prop 的指令与事件前缀
const ATTR_PREFIXES = ['data-', 'aria-'] as const // 忽略的透传属性前缀
// 不参与 prop 比对的内置透传属性
const NOT_A_PROP = new Set([
  'class',
  'style',
  'key',
  'ref',
  'id',
  'is',
  'title',
  'role',
  'tabindex',
  'hidden',
])

/** 已解析的渲染组件声明与模板信息。 */
interface Component {
  name: string
  file: string
  props: ReadonlySet<string>
  required: ReadonlySet<string>
  template: string
}

/** 单次父子组件 prop 传递记录。 */
interface Pass {
  parent: string
  child: string
  prop: string
}

/**
 * 递归收集指定目录下的全部 Vue 文件路径。
 * @param dir 待扫描的目录路径
 */
function vueFiles(dir: string): string[] {
  const found: string[] = []
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry)
    if (statSync(path).isDirectory()) {
      found.push(...vueFiles(path))
    } else if (entry.endsWith('.vue')) {
      found.push(path)
    }
  }
  return found
}

/**
 * 将短横线命名的属性转换为小驼峰命名。
 * @param name 待转换的属性名
 */
function camelOf(name: string): string {
  return name.replace(/-([a-z])/g, (_match, letter: string) =>
    letter.toUpperCase(),
  )
}

/**
 * 从组件源码中提取全部 prop 名称与必填 prop 集合。
 * @param source Vue 组件源码
 */
function propsOf(source: string): {
  props: Set<string>
  required: Set<string>
} {
  const props = new Set<string>()
  const required = new Set<string>()
  const body = DEFINE_PROPS.exec(source)?.[1] ?? ''
  for (const line of body.split('\n')) {
    const match = PROP_LINE.exec(line)
    if (match === null) continue
    const [, name, optional] = match
    if (name === undefined) continue
    props.add(name)
    if (optional === undefined) required.add(name)
  }
  return { props, required }
}

/**
 * 提取组件源码的最外层模板段内容。
 * @param source Vue 组件源码
 */
function templateOf(source: string): string {
  const start = source.indexOf('<template>')
  const end = source.lastIndexOf('</template>')
  return start < 0 || end < start ? '' : source.slice(start, end)
}

/**
 * 解析组件文件列表为结构化组件信息数组。
 * @param files 组件文件路径列表
 */
function componentsOf(files: readonly string[]): Component[] {
  return files.map((file) => {
    const source = readFileSync(file, 'utf8')
    const { props, required } = propsOf(source)
    return {
      name: file.split('/').at(-1)?.replace('.vue', '') ?? '',
      file,
      props,
      required,
      template: templateOf(source),
    }
  })
}

/**
 * 将模板属性名规范化为组件 prop 名；非 prop 属性返回 null。
 * @param raw 模板上原样书写的属性名
 */
function propNameOf(raw: string): string | null {
  const name = raw.startsWith(':') ? raw.slice(1) : raw
  if (DIRECTIVE_PREFIXES.some((prefix) => name.startsWith(prefix))) return null
  if (ATTR_PREFIXES.some((prefix) => name.startsWith(prefix))) return null
  if (name.includes(':') || NOT_A_PROP.has(name)) return null
  return camelOf(name)
}

/**
 * 提取标签属性段中实际传入的 prop 名列表。
 * @param attributes 标签原始属性文本
 */
function passedProps(attributes: string): string[] {
  const found: string[] = []
  for (const match of attributes.matchAll(ATTRIBUTE)) {
    const name = propNameOf(match[1] ?? '')
    if (name !== null) found.push(name)
  }
  return found
}

/**
 * 汇总组件间全部同族子组件调用及其传入的 prop 集合。
 * @param components 已解析的组件信息列表
 */
function usages(components: readonly Component[]): {
  passes: Pass[]
  pairs: { parent: string; child: string; given: Set<string> }[]
} {
  const known = new Map(components.map((one) => [one.name, one]))
  const passes: Pass[] = []
  const pairs: { parent: string; child: string; given: Set<string> }[] = []
  for (const parent of components) {
    for (const match of parent.template.matchAll(CHILD_TAG)) {
      const child = match[1] ?? ''
      if (!known.has(child)) continue
      const given = new Set(passedProps(match[2] ?? ''))
      pairs.push({ parent: parent.name, child, given })
      for (const prop of given) {
        passes.push({ parent: parent.name, child, prop })
      }
    }
  }
  return { passes, pairs }
}

const FILES = vueFiles(RENDER_DIR) // 渲染组件文件路径清单
const COMPONENTS = componentsOf(FILES) // 已解析的渲染组件集合
const PROPS_BY_NAME = new Map(COMPONENTS.map((one) => [one.name, one] as const)) // 组件名到定义信息的映射
const { passes, pairs } = usages(COMPONENTS)

/** 校验组件扫描器自身的解析结果有效性。 */
describe('扫描器自检', () => {
  /** 确认扫描到的渲染组件数量满足下限。 */
  it('渲染件一份不少地扫到了', () => {
    expect(FILES.length).toBeGreaterThanOrEqual(MIN_COMPONENTS)
  })

  /** 确认每个渲染组件均成功提取出模板内容。 */
  it('每个渲染件都提到了模板段', () => {
    const empty = COMPONENTS.filter((one) => one.template === '').map(
      (one) => one.name,
    )

    expect(empty).toEqual([])
  })

  /** 确认已扫描到至少一处同族子组件调用。 */
  it('至少扫到一处同族子组件用法', () => {
    expect(pairs.length).toBeGreaterThan(0)
    expect(passes.length).toBeGreaterThan(0)
  })

  /** 校验短横线命名的属性可正确转换为小驼峰 prop 名。 */
  it('kebab 写法折算成 camel 之后能对上', () => {
    const readSlot = passes.filter(
      (pass) => pass.child === 'Twin2dPrimView' && pass.prop === 'readSlot',
    )

    expect(readSlot.length).toBeGreaterThan(0)
  })

  /** 确认目标组件的必填 prop 已正确解析。 */
  it('必填 prop 的集合真的解析出来了', () => {
    expect([
      ...(PROPS_BY_NAME.get('Twin2dPrimView')?.required ?? []),
    ]).toContain('ctx')
  })
})

/** 校验父组件模板传递的所有 prop 名均已在子组件声明。 */
describe('模板里传出去的 prop 名', () => {
  /** 校验不存在未在子组件 defineProps 中声明的 prop。 */
  it('每一个都在子组件的 defineProps 里', () => {
    const unknown = passes.filter((pass) => {
      const child = PROPS_BY_NAME.get(pass.child)
      return child !== undefined && !child.props.has(pass.prop)
    })

    expect(unknown).toEqual([])
  })
})

/** 校验所有同族子组件调用均完整传递了必填 prop。 */
describe('子组件的必填 prop', () => {
  /** 校验每处子组件调用都不缺失任何必填 prop。 */
  it('每一处用法都一个不缺', () => {
    const missing = pairs.flatMap((pair) => {
      const child = PROPS_BY_NAME.get(pair.child)
      if (child === undefined) return []
      return [...child.required]
        .filter((prop) => !pair.given.has(prop))
        .map((prop) => `${pair.parent} → ${pair.child}.${prop}`)
    })

    expect(missing).toEqual([])
  })
})
