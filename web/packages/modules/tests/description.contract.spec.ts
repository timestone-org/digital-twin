/**
 * @fileoverview 验证全部内置模块均提供符合长度、句数与用语规范的功能描述，并正确序列化进服务端目录。
 */
import { beforeAll, describe, expect, it } from 'vitest'

import { buildModuleCatalog } from '../src/catalog'
import { registerBuiltinModules } from '../src/registerBuiltins'
import { __resetModules, listModules } from '../src/registry'

const MIN_DESCRIPTION_LENGTH = 100 // 模块描述最小字符数
const MAX_DESCRIPTION_LENGTH = 180 // 模块描述最大字符数

const EMPTY_PHRASES = ['用于展示', '用来展示', '一个模块', '本模块用于'] // 禁用的空泛表述
const COLLOQUIAL_PHRASES = ['改喂', '摆着不生效', '画不出来', '够用', '压根'] // 禁用的口语表述

beforeAll(() => {
  __resetModules()
  registerBuiltinModules()
})

/** 内置模块描述完整性与质量契约。 */
describe('内建模块的描述', () => {
  /** 验证每个内置模块均包含非空描述。 */
  it('每一个都有描述', () => {
    const missing = listModules()
      .filter((manifest) => (manifest.description ?? '') === '')
      .map((manifest) => manifest.type)

    expect(missing).toEqual([])
  })

  /** 验证每段描述长度均不低于下限。 */
  it('每一段描述都长过下限', () => {
    const short = listModules()
      .filter(
        (manifest) =>
          (manifest.description ?? '').length < MIN_DESCRIPTION_LENGTH,
      )
      .map(
        (manifest) => `${manifest.type}:${manifest.description?.length ?? 0}`,
      )

    expect(short).toEqual([])
  })

  /** 验证描述不包含空泛套话。 */
  it('描述里没有「用于展示实时数值」这类正确的废话', () => {
    const hollow = listModules().flatMap((manifest) =>
      EMPTY_PHRASES.filter((phrase) =>
        (manifest.description ?? '').includes(phrase),
      ).map((phrase) => `${manifest.type}:${phrase}`),
    )

    expect(hollow).toEqual([])
  })

  /** 验证全部描述满足 3 至 4 句及字符数区间要求。 */
  it('全部描述保持 3–4 句与 100–180 字', () => {
    const invalid = listModules().flatMap((manifest) => {
      const description = manifest.description ?? ''
      const sentences = description.match(/[。！？]/g)?.length ?? 0
      const length = description.length
      return length >= MIN_DESCRIPTION_LENGTH &&
        length <= MAX_DESCRIPTION_LENGTH &&
        sentences >= 3 &&
        sentences <= 4
        ? []
        : [`${manifest.type}:${String(length)}字/${String(sentences)}句`]
    })

    expect(invalid).toEqual([])
  })

  /** 验证描述不包含口语化表达。 */
  it('描述不使用口语化表达', () => {
    const colloquial = listModules().flatMap((manifest) =>
      COLLOQUIAL_PHRASES.filter((phrase) =>
        (manifest.description ?? '').includes(phrase),
      ).map((phrase) => `${manifest.type}:${phrase}`),
    )

    expect(colloquial).toEqual([])
  })

  /** 验证模块描述已序列化进服务端模块目录。 */
  it('描述序列化进了服务端目录', () => {
    const catalog = buildModuleCatalog(listModules())
    const modules = catalog.modules

    expect(Array.isArray(modules)).toBe(true)
    const described = (Array.isArray(modules) ? modules : []).filter(
      (module) =>
        typeof module === 'object' &&
        module !== null &&
        !Array.isArray(module) &&
        typeof module.description === 'string' &&
        module.description.length >= MIN_DESCRIPTION_LENGTH,
    )

    expect(described).toHaveLength(listModules().length)
  })
})
