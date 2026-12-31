/**
 * @fileoverview 验证服务端模块目录快照与前端内置模块清单完全一致，并包含必要的元数据字段。
 */
import {
  BINDING_DATA_TYPES,
  CHROME_KEYS,
  CONFIG_FIELD_TYPES,
} from '@dt/contracts'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'

import type { CatalogJson } from '../src/catalog'
import { buildModuleCatalog } from '../src/catalog'
import { registerBuiltinModules } from '../src/registerBuiltins'
import { __resetModules, listModules } from '../src/registry'

// 服务端模块目录快照路径
const CATALOG_FILE = join(
  process.cwd(),
  '..',
  'server',
  'services',
  'platform-server',
  'src',
  'platform_server',
  'apps',
  'dashboard',
  'module_types.json',
)

/** 序列化当前已注册模块的目录 JSON 字符串。 */
function serialized(): string {
  return `${JSON.stringify(buildModuleCatalog(listModules()), null, 2)}\n`
}

beforeAll(() => {
  __resetModules()
  registerBuiltinModules()
})

/** 模块清单与服务端目录的一致性契约。 */
describe('模块清单的两侧一致', () => {
  /** 验证序列化后的模块目录与服务端快照逐字一致。 */
  it('服务端目录就是本仓清单的序列化结果', async () => {
    await expect(serialized()).toMatchFileSnapshot(CATALOG_FILE)
  })

  /** 验证编辑器侧适配声明字段不会写入服务端目录。 */
  it('编辑器侧的适配声明不进服务端目录', () => {
    const text = serialized()

    expect(text).not.toContain('unsupported_chrome_keys')
    expect(text).not.toContain('unsupportedChromeKeys')
    expect(text).not.toContain('interaction_events')
    expect(text).not.toContain('interactionEvents')
  })

  /** 验证画布演示数据与组件引用不会写入服务端目录。 */
  it('画布侧的演示数据不进服务端目录', () => {
    const text = serialized()

    expect(text).not.toContain('"preview"')
    expect(text).not.toContain('"component"')
  })
})

/** 模块目录中面向配置生成与校验的字段序列化契约。 */
describe('给模型读的那几段', () => {
  /** 验证模块外观预设及其配置值完整序列化。 */
  it('预设连同它的值一起序列化', () => {
    const catalog = buildModuleCatalog(listModules())
    const declared = listModules().filter(
      (manifest) => (manifest.configPresets ?? []).length > 0,
    )
    const serializedCount = modulesOf(catalog).filter((module) =>
      Array.isArray(module.config_presets),
    )

    expect(declared.length).toBeGreaterThan(0)
    expect(serializedCount).toHaveLength(declared.length)
    for (const module of serializedCount) {
      for (const preset of module.config_presets as CatalogJson[]) {
        expect(typeof preset.id).toBe('string')
        expect(typeof preset.config).toBe('object')
      }
    }
  })

  /** 验证子编辑器声明被序列化且指向存在的配置字段键。 */
  it('子编辑器声明序列化，且指名它接管哪个配置键', () => {
    const catalog = buildModuleCatalog(listModules())
    const declared = listModules().filter(
      (manifest) => manifest.subEditor !== undefined,
    )
    const serializedOnes = modulesOf(catalog).filter(
      (module) => module.sub_editor !== undefined,
    )

    expect(declared.length).toBeGreaterThan(0)
    expect(serializedOnes).toHaveLength(declared.length)
    for (const module of serializedOnes) {
      const editor = module.sub_editor as CatalogJson
      const keys = (module.config_schema as CatalogJson[]).map(
        (field) => field.key,
      )
      expect(keys).toContain(editor.config_key)
    }
  })

  /** 验证模块出厂配置字段被序列化。 */
  it('出厂配置序列化', () => {
    const catalog = buildModuleCatalog(listModules())
    const declared = listModules().filter(
      (manifest) => manifest.defaultConfig !== undefined,
    )
    const serializedOnes = modulesOf(catalog).filter(
      (module) => module.default_config !== undefined,
    )

    expect(declared.length).toBeGreaterThan(0)
    expect(serializedOnes).toHaveLength(declared.length)
  })

  /** 验证字段类型与数据类型图例完整且位于模块表之前。 */
  it('两张图例逐档铺满，且摆在模块表之前', () => {
    const catalog = buildModuleCatalog(listModules())
    const fieldTypes = catalog.field_types as CatalogJson[]
    const dataTypes = catalog.binding_data_types as CatalogJson[]

    expect(fieldTypes.map((one) => one.type).sort()).toEqual(
      [...CONFIG_FIELD_TYPES].sort(),
    )
    expect(dataTypes.map((one) => one.type).sort()).toEqual(
      [...BINDING_DATA_TYPES].sort(),
    )
    for (const row of [...fieldTypes, ...dataTypes]) {
      const doc = row.doc
      expect(typeof doc).toBe('string')
      expect(typeof doc === 'string' ? doc.length : 0).toBeGreaterThan(10)
    }
    const keys = Object.keys(catalog)
    expect(keys.indexOf('field_types')).toBeLessThan(keys.indexOf('modules'))
  })

  /** 验证外壳键词汇表完整序列化且枚举项包含可选值列表。 */
  it('外壳键词汇表整份序列化，枚举档带上取值名单', () => {
    const catalog = buildModuleCatalog(listModules())
    const rows = catalog.chrome_keys as CatalogJson[]

    expect(rows.map((row) => row.key)).toEqual(
      CHROME_KEYS.map((spec) => spec.key),
    )
    for (const [index, row] of rows.entries()) {
      const spec = CHROME_KEYS[index]
      expect(row.type).toBe(spec?.type)
      expect(row.values).toEqual(
        spec !== undefined && 'values' in spec ? [...spec.values] : undefined,
      )
    }
  })

  /** 验证内容键被序列化且均存在于模块顶层配置键中。 */
  it('内容键序列化，且每一个都真在该模块的顶层键里', () => {
    const catalog = buildModuleCatalog(listModules())
    const declared = listModules().filter(
      (manifest) => manifest.contentKeys !== undefined,
    )
    const serializedOnes = modulesOf(catalog).filter(
      (module) => module.content_keys !== undefined,
    )

    expect(declared.length).toBeGreaterThan(0)
    expect(serializedOnes).toHaveLength(declared.length)
    for (const module of serializedOnes) {
      const keys = (module.config_schema as CatalogJson[]).map(
        (field) => field.key,
      )
      for (const key of module.content_keys as string[]) {
        expect(keys).toContain(key)
      }
    }
  })
})

/**
 * 提取目录中的模块列表并收窄为对象数组。
 * @param catalog 模块目录对象
 */
function modulesOf(catalog: CatalogJson): CatalogJson[] {
  const modules = catalog.modules
  return Array.isArray(modules) ? (modules as CatalogJson[]) : []
}
