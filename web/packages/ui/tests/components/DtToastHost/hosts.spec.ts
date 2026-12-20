/** @fileoverview 验证消息提示宿主与确认框宿主的无障碍播报及关闭结算契约。 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import DtConfirmHost from '../../../src/components/DtConfirmHost/DtConfirmHost.vue'
import DtToastHost from '../../../src/components/DtToastHost/DtToastHost.vue'
import { useConfirm } from '../../../src/composables/useConfirm'
import { useToast } from '../../../src/composables/useToast'

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  useConfirm().resolve(false)
})

/** 校验消息提示宿主的播报语义、渲染内容与关闭操作。 */
describe('DtToastHost', () => {
  /** 验证提示容器暴露礼貌增量播报区域属性。 */
  it('容器是 polite live region，且只播报新增的那条', () => {
    mount(DtToastHost)
    const host = document.querySelector('.dt-toasts')
    expect(host?.getAttribute('aria-live')).toBe('polite')
    expect(host?.getAttribute('aria-atomic')).toBe('false')
  })

  /** 验证队列中的提示标题与正文正常渲染。 */
  it('渲染队列里的消息', async () => {
    const wrapper = mount(DtToastHost)
    useToast().success('已保存', { title: '用户管理' })
    await flushPromises()
    expect(document.body.textContent).toContain('已保存')
    expect(document.body.textContent).toContain('用户管理')
    void wrapper
  })

  /** 验证错误提示使用警告角色而成功提示不打断播报。 */
  it('失败与警告用 alert 打断朗读，成功不打断', async () => {
    mount(DtToastHost)
    const toast = useToast()
    toast.error('炸了')
    toast.success('好了')
    await flushPromises()
    const roles = [...document.querySelectorAll('.dt-toast')].map((node) =>
      node.getAttribute('role'),
    )
    expect(roles).toEqual(['alert', null])
  })

  /** 验证点击关闭按钮将对应消息移出队列。 */
  it('关闭按钮把那条移出队列', async () => {
    mount(DtToastHost)
    useToast().info('甲', { duration: 0 })
    await flushPromises()
    document
      .querySelector<HTMLButtonElement>('[aria-label="关闭消息"]')
      ?.click()
    await flushPromises()
    expect(useToast().toasts.value).toHaveLength(0)
  })
})

/** 校验确认框宿主的展示内容及各关闭路径的结果返回。 */
describe('DtConfirmHost', () => {
  /** 挂载确认框宿主并发起待确认请求。 */
  function open(): Promise<boolean> {
    mount(DtConfirmHost)
    return useConfirm().ask({
      title: '删除用户',
      message: '不可恢复',
      confirmText: '删除',
      danger: true,
    })
  }

  /**
   * 查找并点击包含指定文案的按钮。
   * @param text 目标按钮文案片段。
   */
  function click(text: string): void {
    const button = [...document.querySelectorAll('button')].find((node) =>
      node.textContent?.includes(text),
    )
    button?.click()
  }

  /** 验证无待确认请求时不渲染对话框。 */
  it('没有待确认项时不渲染任何东西', () => {
    mount(DtConfirmHost)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  /** 验证确认框渲染传入的标题与说明文本。 */
  it('渲染标题与说明', async () => {
    const answer = open()
    await flushPromises()
    expect(document.body.textContent).toContain('删除用户')
    expect(document.body.textContent).toContain('不可恢复')
    click('取消')
    await answer
  })

  /** 验证点击确认按钮返回真值。 */
  it('点确定 resolve 为 true', async () => {
    const answer = open()
    await flushPromises()
    click('删除')
    await expect(answer).resolves.toBe(true)
  })

  /** 验证点击取消按钮返回假值。 */
  it('点取消 resolve 为 false', async () => {
    const answer = open()
    await flushPromises()
    click('取消')
    await expect(answer).resolves.toBe(false)
  })

  /** 验证按下 Esc 键关闭确认框并返回假值。 */
  it('Esc 关闭也要 resolve，否则调用方永远挂着', async () => {
    const answer = open()
    await flushPromises()
    document
      .querySelector('.dt-modal')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    await expect(answer).resolves.toBe(false)
  })

  /** 验证点击遮罩层关闭确认框并返回假值。 */
  it('点遮罩关闭同样 resolve', async () => {
    const answer = open()
    await flushPromises()
    document
      .querySelector<HTMLElement>('.dt-modal__backdrop')
      ?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect(answer).resolves.toBe(false)
  })

  /** 验证确认与取消按钮支持默认文案展示。 */
  it('确认文案与取消文案可定制，缺省是「确定 / 取消」', async () => {
    mount(DtConfirmHost)
    const answer = useConfirm().ask({ message: '继续？' })
    await flushPromises()
    expect(document.body.textContent).toContain('确定')
    expect(document.body.textContent).toContain('取消')
    click('取消')
    await answer
  })
})
