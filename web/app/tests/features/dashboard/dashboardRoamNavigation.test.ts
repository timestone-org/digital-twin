/** @fileoverview 跨系统联动仅把漫游播放状态交给本次跳转的目标页。 */
import { describe, expect, it, vi } from 'vitest'
import { DashboardRoamNavigation } from '@/features/dashboard/dashboardRoamNavigation'

/** 构造跨系统漫游导航测试夹具。 */
function fixture() {
  let address = 'air'
  let loaded = 'air'
  const push = vi.fn<(target: string) => Promise<unknown>>(() =>
    Promise.resolve(),
  )
  const replace = vi.fn<(target: string) => Promise<unknown>>(() =>
    Promise.resolve(),
  )
  const navigation = new DashboardRoamNavigation({
    routeHandle: () => address,
    loadedHandle: () => loaded,
    push,
    replace,
  })
  /**
   * 模拟路由切换并通知导航器。
   * @param target 目标大屏句柄
   */
  function visit(target: string): void {
    address = target
    navigation.routeChanged()
  }
  return {
    navigation,
    push,
    replace,
    visit,
    /** 让下一次导航 push 自动完成目标路由切换。 */
    accept() {
      push.mockImplementationOnce((target) => {
        visit(target)
        return Promise.resolve()
      })
    },
    /**
     * 更新当前已加载大屏句柄。
     * @param target 已加载大屏句柄
     */
    load(target: string) {
      loaded = target
    },
  }
}

/** 验证跨系统漫游跳转时的续播交接行为。 */
describe('跨系统漫游', () => {
  /** 验证播放中手动换屏仅向目标页交接一次续播状态并忽略旧屏停止事件。 */
  it('播放中手动换屏只续播目标文档一次，并忽略前一屏的停止事件', () => {
    const f = fixture()
    const old = Symbol()
    f.navigation.port.setPlaying(old, true)
    f.accept()

    f.navigation.navigate('boiler')
    expect(f.navigation.port.consumeResume()).toBeUndefined()
    f.navigation.port.setPlaying(old, null)
    f.load('boiler')
    expect(f.navigation.port.consumeResume()).toBe(true)
    expect(f.navigation.port.consumeResume()).toBeUndefined()
    expect(f.push).toHaveBeenCalledExactlyOnceWith('boiler')
  })

  /** 验证手动暂停与普通跳转各自保留对应的播放语义。 */
  it('手动暂停后换屏继续暂停，普通大屏跳转沿用目标自己的自动播放设置', () => {
    const paused = fixture()
    paused.navigation.port.setPlaying(Symbol(), false)
    paused.accept()
    paused.navigation.navigate('boiler')
    paused.load('boiler')
    expect(paused.navigation.port.consumeResume()).toBe(false)

    const ordinary = fixture()
    ordinary.accept()
    ordinary.navigation.navigate('boiler')
    ordinary.load('boiler')
    expect(ordinary.navigation.port.consumeResume()).toBeUndefined()
  })

  /** 验证自然完成联动时续播且无跨屏动作时不污染后续手动导航。 */
  it('自然完成可续播，完成的联动没有跨屏动作时不会影响下一次手动导航', () => {
    const f = fixture()
    const owner = Symbol()
    f.navigation.port.setPlaying(owner, false)
    f.replace.mockImplementationOnce((target) => {
      f.visit(target)
      return Promise.resolve()
    })
    f.navigation.port.complete(owner, () => f.navigation.navigate('boiler'))
    f.load('boiler')
    expect(f.navigation.port.consumeResume()).toBe(true)
    expect(f.replace).toHaveBeenCalledExactlyOnceWith('boiler')
    expect(f.push).not.toHaveBeenCalled()

    const disabled = fixture()
    disabled.navigation.port.setPlaying(owner, false)
    disabled.navigation.port.complete(owner, () => {})
    disabled.accept()
    disabled.navigation.navigate('boiler')
    disabled.load('boiler')
    expect(disabled.navigation.port.consumeResume()).toBe(false)
  })

  /** 验证失败或被替换的导航不会将续播状态残留给后续页面。 */
  it('失败或中途被替换的导航不会把续播留给之后访问的页面', async () => {
    const f = fixture()
    const owner = Symbol()
    f.navigation.port.setPlaying(owner, true)
    f.push.mockRejectedValueOnce(Error('导航失败'))
    f.navigation.navigate('boiler')
    await Promise.resolve()
    await Promise.resolve()
    f.visit('boiler')
    f.load('boiler')
    expect(f.navigation.port.consumeResume()).toBeUndefined()

    f.navigation.port.setPlaying(owner, true)
    f.navigation.navigate('air')
    f.visit('unrelated')
    f.visit('air')
    f.load('air')
    expect(f.navigation.port.consumeResume()).toBeUndefined()
  })

  /** 验证导航器仅接受单次有效跳转并忽略自跳、空句柄和已卸载源。 */
  it('只接受一次导航，忽略自跳、尚无文档和已经卸载的漫游源', () => {
    const f = fixture()
    const owner = Symbol()
    f.navigation.port.setPlaying(owner, true)
    f.navigation.navigate('air')
    f.navigation.navigate('')
    f.navigation.navigate('boiler')
    f.navigation.navigate('unrelated')
    expect(f.push).toHaveBeenCalledExactlyOnceWith('boiler')

    f.visit('boiler')
    f.navigation.navigate('unrelated')
    expect(f.push).toHaveBeenCalledTimes(1)
    f.load('boiler')
    f.navigation.clearHandoff()
    expect(f.navigation.port.consumeResume()).toBeUndefined()
    f.navigation.port.complete(
      owner,
      vi.fn(() => f.navigation.navigate('air')),
    )
    expect(f.push).toHaveBeenCalledTimes(1)
  })
})
