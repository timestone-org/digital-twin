/** @fileoverview 验证主题偏好的默认深色策略、持久化、异常容错、系统配色跟随及单例共享行为。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const STORAGE_KEY = 'dt.theme' // 主题偏好存储键
const SYSTEM = 'system' // 跟随系统主题偏好取值

/** 系统配色变化监听器类型。 */
type MediaListener = (event: { matches: boolean }) => void

/**
 * 模拟媒体查询接口并返回手动触发配色变化的方法。
 * @param matches 初始是否匹配浅色模式
 * @param withListener 是否暴露变化监听注册方法
 */
function stubMatchMedia(matches: boolean, withListener = true) {
  const listeners: MediaListener[] = []
  const query = {
    matches,
    ...(withListener
      ? {
          addEventListener: (_name: string, handler: MediaListener) => {
            listeners.push(handler)
          },
        }
      : {}),
  }
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => query),
  )
  return {
    /**
     * 触发已注册的媒体查询监听回调。
     * @param next 新的浅色模式匹配结果
     */
    emit(next: boolean) {
      for (const handler of listeners) handler({ matches: next })
    },
  }
}

/** 重置模块缓存并重新导入主题偏好组合式函数模块。 */
async function freshModule() {
  vi.resetModules()
  return import('@/composables/useThemePreference')
}

beforeEach(() => {
  localStorage.clear()
  stubMatchMedia(false)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** 默认深色主题策略测试。 */
describe('useThemePreference · 缺省是深色', () => {
  /** 验证无存储记录时默认偏好为深色主题。 */
  it('没存过时给默认深色，不是跟随系统', async () => {
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { useThemePreference } = await freshModule()
    expect(useThemePreference().preference.value).toBe(DEFAULT_THEME_ID)
  })

  /** 验证未显式选择时即使系统偏浅色仍解析为默认深色主题。 */
  it('系统偏浅色也照样是深色——浅色只在显式选过之后才出现', async () => {
    stubMatchMedia(true)
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { useThemePreference } = await freshModule()
    expect(useThemePreference().resolvedId.value).toBe(DEFAULT_THEME_ID)
  })

  /** 验证未显式设置偏好时不会向本地存储写入默认值。 */
  it('缺省不落盘——存下来就把这一刻的默认焊死，之后换默认他也不动', async () => {
    const { useThemePreference } = await freshModule()
    useThemePreference()
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull()
  })
})

/** 主题偏好持久化与合法性校验测试。 */
describe('useThemePreference · 持久化', () => {
  /** 验证已选主题能够持久化并在重新加载后恢复。 */
  it('选过的主题下次进来还在', async () => {
    const first = await freshModule()
    first.useThemePreference().setPreference('emerald')
    expect(localStorage.getItem(STORAGE_KEY)).toBe('emerald')

    const second = await freshModule()
    expect(second.useThemePreference().preference.value).toBe('emerald')
  })

  /** 验证选择跟随系统时持久化为 system 标识。 */
  it('选「跟随系统」存的是 system 这一档，不是把键清掉', async () => {
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference('light')
    handle.setPreference(SYSTEM_PREFERENCE)
    expect(localStorage.getItem(STORAGE_KEY)).toBe(SYSTEM)
  })

  /** 验证已存储 system 时重新加载后继续跟随系统配色。 */
  it('存着 system 时下次进来仍是跟随系统', async () => {
    localStorage.setItem(STORAGE_KEY, SYSTEM)
    stubMatchMedia(true)
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    expect(handle.preference.value).toBe(SYSTEM_PREFERENCE)
    expect(handle.resolvedId.value).toBe('light')
  })

  /** 验证读取到未知主题标识时回退到默认深色主题。 */
  it('认不出的值落回默认深色——原样灌给引擎会静默回退，显示的和存的对不上', async () => {
    localStorage.setItem(STORAGE_KEY, 'no-such-theme')
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { useThemePreference } = await freshModule()
    expect(useThemePreference().preference.value).toBe(DEFAULT_THEME_ID)
  })

  /** 验证设置未知主题标识时回退到默认深色主题。 */
  it('setPreference 同样挡野值', async () => {
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference('no-such-theme')
    expect(handle.preference.value).toBe(DEFAULT_THEME_ID)
  })
})

/** 存储不可用时的容错测试。 */
describe('useThemePreference · 存储不可用', () => {
  /** 验证读取存储抛异常时回退为默认深色主题。 */
  it('读会抛（无痕模式）也照常起来，退化成默认深色', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { useThemePreference } = await freshModule()
    expect(useThemePreference().preference.value).toBe(DEFAULT_THEME_ID)
  })

  /** 验证写入存储抛异常时当前会话内仍能正常切换主题。 */
  it('写会抛也不影响本次会话内生效', async () => {
    const { useThemePreference } = await freshModule()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    const handle = useThemePreference()
    handle.setPreference('cobalt-deep')
    expect(handle.preference.value).toBe('cobalt-deep')
  })
})

/** 跟随系统配色模式行为测试。 */
describe('useThemePreference · 跟随系统', () => {
  /** 验证系统为浅色模式时解析为浅色主题。 */
  it('系统偏浅色时解析成浅色主题', async () => {
    stubMatchMedia(true)
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference(SYSTEM_PREFERENCE)
    expect(handle.resolvedId.value).toBe('light')
  })

  /** 验证系统为深色模式时解析为默认深色主题。 */
  it('系统偏深色时解析成默认深色主题', async () => {
    stubMatchMedia(false)
    const { DEFAULT_THEME_ID } = await import('@dt/tokens')
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference(SYSTEM_PREFERENCE)
    expect(handle.resolvedId.value).toBe(DEFAULT_THEME_ID)
  })

  /** 验证运行期间系统配色变更时解析结果同步更新。 */
  it('系统深浅在运行中变了，生效的主题跟着变', async () => {
    const media = stubMatchMedia(false)
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference(SYSTEM_PREFERENCE)
    expect(handle.resolvedId.value).toBe('dark-tech')

    media.emit(true)
    expect(handle.resolvedId.value).toBe('light')
  })

  /** 验证显式选择固定主题后不再响应系统配色变更。 */
  it('选了具体主题就不再理会系统深浅', async () => {
    const media = stubMatchMedia(false)
    const { useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference('lava-amber')

    media.emit(true)
    expect(handle.resolvedId.value).toBe('lava-amber')
  })

  /** 验证媒体查询对象不支持事件监听时仍保留初始解析结果。 */
  it('MediaQueryList 没有 addEventListener 时只保留初值，不整个崩掉', async () => {
    stubMatchMedia(true, false)
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference(SYSTEM_PREFERENCE)
    expect(handle.resolvedId.value).toBe('light')
  })

  /** 验证运行环境缺乏媒体查询能力时回退为默认深色主题。 */
  it('环境没有 matchMedia 时退回默认深色', async () => {
    vi.stubGlobal('matchMedia', undefined)
    const { SYSTEM_PREFERENCE, useThemePreference } = await freshModule()
    const handle = useThemePreference()
    handle.setPreference(SYSTEM_PREFERENCE)
    expect(handle.resolvedId.value).toBe('dark-tech')
  })
})

/** 单例状态与主题选项清单测试。 */
describe('useThemePreference · 单例', () => {
  /** 验证多次获取句柄共享同一份主题偏好状态。 */
  it('两处取到的是同一份状态——各持一份的话切换器点了不生效', async () => {
    const { useThemePreference } = await freshModule()
    const topbar = useThemePreference()
    const injector = useThemePreference()

    topbar.setPreference('nebula-violet')
    expect(injector.preference.value).toBe('nebula-violet')
    expect(injector.resolvedId.value).toBe('nebula-violet')
  })

  /** 验证选项列表包含全部内置主题。 */
  it('options 列出全部内置主题', async () => {
    const { listThemes } = await import('@dt/tokens')
    const { useThemePreference } = await freshModule()
    expect(useThemePreference().options.value.map((theme) => theme.id)).toEqual(
      listThemes().map((theme) => theme.id),
    )
  })
})
