/**
 * @fileoverview 验证消息提示队列的入队、按类型定时移除、手动关闭、
 * 队列上限裁剪与相邻去重契约。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { useToast } from '../../src/composables/useToast'

beforeEach(() => {
  useToast().clear()
  vi.useFakeTimers()
})

afterEach(() => {
  useToast().clear()
  vi.useRealTimers()
})

/** 验证 useToast 共享队列的状态流转与定时器契约。 */
describe('useToast', () => {
  /** 验证提示入队后可读取对应内容与级别。 */
  it('入队后能读到', () => {
    const toast = useToast()
    toast.success('已保存')
    expect(toast.toasts.value).toHaveLength(1)
    expect(toast.toasts.value[0]?.message).toBe('已保存')
    expect(toast.toasts.value[0]?.intent).toBe('success')
  })

  /** 验证多次调用 useToast 访问同一共享队列。 */
  it('全应用共用同一个队列', () => {
    useToast().info('甲')
    expect(useToast().toasts.value).toHaveLength(1)
  })

  /** 验证成功级别提示在默认时长后自动消失。 */
  it('成功类到点自动消失', () => {
    const toast = useToast()
    toast.success('已保存')
    vi.advanceTimersByTime(3500)
    expect(toast.toasts.value).toHaveLength(0)
  })

  /** 验证失败级别提示具有更长的默认停留时间。 */
  it('失败类停留更久——失败信息要读完', () => {
    const toast = useToast()
    toast.error('保存失败')
    vi.advanceTimersByTime(3500)
    expect(toast.toasts.value).toHaveLength(1)
    vi.advanceTimersByTime(2500)
    expect(toast.toasts.value).toHaveLength(0)
  })

  /** 验证 duration 为 0 的提示不会自动消失。 */
  it('duration=0 不自动消失，要用户自己关', () => {
    const toast = useToast()
    toast.info('要点确认的事', { duration: 0 })
    vi.advanceTimersByTime(60_000)
    expect(toast.toasts.value).toHaveLength(1)
  })

  /** 验证手动关闭后已清理的定时器不会影响后续提示。 */
  it('手动关掉后，原来的定时器不再动别人', () => {
    const toast = useToast()
    const id = toast.info('甲')
    toast.dismiss(id)
    toast.info('乙')
    vi.advanceTimersByTime(3499)
    expect(toast.toasts.value.map((item) => item.message)).toEqual(['乙'])
  })

  /** 验证可选标题字段能够正确写入提示项。 */
  it('title 可选，缺省不渲染标题', () => {
    const toast = useToast()
    toast.warning('注意', { title: '权限变更' })
    expect(toast.toasts.value[0]?.title).toBe('权限变更')
  })

  /** 验证多条提示按入队顺序保存。 */
  it('多条按入队顺序排列', () => {
    const toast = useToast()
    toast.info('甲')
    toast.info('乙')
    expect(toast.toasts.value.map((item) => item.message)).toEqual(['甲', '乙'])
  })

  /** 验证 clear 清空全部提示并停止全部定时器。 */
  it('clear 一次清空并停掉全部定时器', () => {
    const toast = useToast()
    toast.info('甲')
    toast.info('乙')
    toast.clear()
    expect(toast.toasts.value).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })

  /** 验证队列最多保留 5 条并淘汰最早条目及其定时器。 */
  it('最多同时挂 5 条，再来就挤掉最早那条并停掉它的定时器', () => {
    const toast = useToast()
    for (let index = 1; index <= 8; index += 1)
      toast.error(`第 ${index} 批失败`)
    expect(toast.toasts.value.map((item) => item.message)).toEqual([
      '第 4 批失败',
      '第 5 批失败',
      '第 6 批失败',
      '第 7 批失败',
      '第 8 批失败',
    ])
    expect(vi.getTimerCount()).toBe(5)
  })

  /** 验证连续同文同类提示合并为一条并重置停留时间。 */
  it('与最新一条同文同类时不叠一条，只把它的停留时间重新计起', () => {
    const toast = useToast()
    const first = toast.error('网络断了')
    vi.advanceTimersByTime(5000)
    const second = toast.error('网络断了')
    expect(second).toBe(first)
    expect(toast.toasts.value).toHaveLength(1)
    vi.advanceTimersByTime(5000)
    expect(toast.toasts.value).toHaveLength(1)
    vi.advanceTimersByTime(1000)
    expect(toast.toasts.value).toHaveLength(0)
  })

  /** 验证同文但不同级别的提示各自独立入队。 */
  it('同文但类别不同照样各占一条', () => {
    const toast = useToast()
    toast.info('同步')
    toast.error('同步')
    expect(toast.toasts.value).toHaveLength(2)
  })
})
