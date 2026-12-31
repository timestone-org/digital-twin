/** @fileoverview 验证二次确认组合式函数的待确认状态与异步决议契约。 */
import { afterEach, describe, expect, it } from 'vitest'

import { useConfirm } from '../../src/composables/useConfirm'

afterEach(() => {
  useConfirm().resolve(false)
})

/** 验证 useConfirm 的确认、取消、状态清理与并发替换行为。 */
describe('useConfirm', () => {
  /** 验证发起确认后暴露调用方传入的文案与危险标记。 */
  it('ask 之后有待确认项，带上调用方给的文案', () => {
    const confirm = useConfirm()
    void confirm.ask({ message: '将删除账号', title: '删除用户', danger: true })
    expect(confirm.pending.value?.message).toBe('将删除账号')
    expect(confirm.pending.value?.title).toBe('删除用户')
    expect(confirm.pending.value?.danger).toBe(true)
  })

  /** 验证确认决议返回 true。 */
  it('确定 → true', async () => {
    const confirm = useConfirm()
    const answer = confirm.ask({ message: '删？' })
    confirm.resolve(true)
    await expect(answer).resolves.toBe(true)
  })

  /** 验证取消决议返回 false。 */
  it('取消 → false', async () => {
    const confirm = useConfirm()
    const answer = confirm.ask({ message: '删？' })
    confirm.resolve(false)
    await expect(answer).resolves.toBe(false)
  })

  /** 验证决议完成后清空当前待确认项。 */
  it('结掉之后清空待确认项', async () => {
    const confirm = useConfirm()
    const answer = confirm.ask({ message: '删？' })
    confirm.resolve(true)
    await answer
    expect(confirm.pending.value).toBeNull()
  })

  /** 验证新请求到来时自动取消前一个未决请求。 */
  it('前一个还没结就再问，前一个判取消——不然它的 await 永远挂着', async () => {
    const confirm = useConfirm()
    const first = confirm.ask({ message: '第一个' })
    const second = confirm.ask({ message: '第二个' })
    await expect(first).resolves.toBe(false)
    expect(confirm.pending.value?.message).toBe('第二个')
    confirm.resolve(true)
    await expect(second).resolves.toBe(true)
  })

  /** 验证无待确认项时调用 resolve 安全无副作用。 */
  it('没有待确认项时 resolve 不炸', () => {
    expect(() => {
      useConfirm().resolve(true)
    }).not.toThrow()
  })
})
