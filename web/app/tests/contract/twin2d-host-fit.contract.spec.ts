/**
 * @fileoverview 校验 2D 孪生子编辑器读取的宿主适配配置键与 `twin-2d-view` 模块清单一致。
 */
import { getModule, registerBuiltinModules } from '@dt/modules'
import { beforeAll, describe, expect, it } from 'vitest'

import { TWIN_2D_HOST_FIT_KEYS } from '@/pages/Twin2dEditor/scripts/hostFit'

const MODULE_TYPE = 'twin-2d-view' // 受测模块类型标识

beforeAll(() => {
  registerBuiltinModules()
})

/** 校验子编辑器宿主适配配置键与模块清单的一致性。 */
describe('子编辑器读的模块配置键', () => {
  /** 确认目标模块清单已成功注册并包含配置模式。 */
  it('清单确实注册进来了（注册不上就等于这条闸没跑）', () => {
    expect(getModule(MODULE_TYPE)?.configSchema.length).toBeGreaterThan(0)
  })

  /** 校验子编辑器读取的每个配置键均在模块配置模式中声明。 */
  it('每一个都在清单的 configSchema 里', () => {
    const declared = new Set(
      (getModule(MODULE_TYPE)?.configSchema ?? []).map((field) => field.key),
    )

    const missing = Object.values(TWIN_2D_HOST_FIT_KEYS).filter(
      (key) => !declared.has(key),
    )
    expect(missing).toEqual([])
  })

  /** 校验模块清单声明的子编辑器路由指向当前编辑页。 */
  it('这一页正是那个模块的子编辑器，读它的键才算数', () => {
    expect(getModule(MODULE_TYPE)?.subEditor?.routeName).toBe('twin-2d-editor')
  })
})
