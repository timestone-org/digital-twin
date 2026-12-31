/** @fileoverview 确认框与页面弹窗的层级叠放契约测试。 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import DtConfirmHost from '../../src/components/DtConfirmHost/DtConfirmHost.vue'
import DtModal from '../../src/components/DtModal/DtModal.vue'
import { useConfirm } from '../../src/composables/useConfirm'

enableAutoUnmount(afterEach)

afterEach(() => {
  useConfirm().resolve(false)
})

// 设计令牌样式文件路径
const TOKENS_SCSS = join(
  process.cwd(),
  'packages',
  'tokens',
  'src',
  'tokens.scss',
)

/**
 * 读取指定层级令牌的 z-index 数值。
 * @param name 层级令牌名称
 */
function layer(name: string): number {
  const found = new RegExp(`--z-${name}:\\s*(\\d+)`).exec(
    readFileSync(TOKENS_SCSS, 'utf8'),
  )
  return Number(found?.[1] ?? Number.NaN)
}

/** 验证全局层级令牌的大小顺序契约。 */
describe('层级标尺', () => {
  /** 验证确认框层级高于普通弹窗且低于消息提示。 */
  it('确认框在弹窗之上、消息之下', () => {
    expect(layer('confirm')).toBeGreaterThan(layer('modal'))
    expect(layer('confirm')).toBeLessThan(layer('toast'))
  })
})

/** 验证确认框与普通页面弹窗的层级归属。 */
describe('确认框叠在提问的弹窗上', () => {
  /** 验证先挂确认宿主再挂弹窗时节点顺序前置。 */
  it('宿主先挂、页面弹窗后挂——同层的话确认框必被盖住', async () => {
    mount(DtConfirmHost)
    mount(DtModal, { props: { modelValue: true, title: '公开分享' } })
    void useConfirm().ask({ message: '重新发布会换一条链接' })
    await Promise.resolve()

    const roots = [...document.querySelectorAll('.dt-modal')]
    const confirmAt = roots.findIndex((node) =>
      node.textContent?.includes('重新发布会换一条链接'),
    )
    const askerAt = roots.findIndex((node) =>
      node.textContent?.includes('公开分享'),
    )
    expect(confirmAt).toBeGreaterThanOrEqual(0)
    expect(confirmAt).toBeLessThan(askerAt)
  })

  /** 验证确认框与页面弹窗分别使用各自层级修饰类。 */
  it('所以确认框走 confirm 层，页面弹窗走默认的 modal 层', async () => {
    mount(DtConfirmHost)
    mount(DtModal, { props: { modelValue: true, title: '公开分享' } })
    void useConfirm().ask({ message: '重新发布会换一条链接' })
    await Promise.resolve()

    expect(document.querySelector('.dt-modal--confirm')?.textContent).toContain(
      '重新发布会换一条链接',
    )
    expect(document.querySelector('.dt-modal--modal')?.textContent).toContain(
      '公开分享',
    )
  })
})
