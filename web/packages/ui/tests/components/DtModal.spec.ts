/** @fileoverview DtModal 的关闭拦截、焦点管理、缓存隐藏与过渡动效契约测试。 */
import { afterEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'

import DtModal from '../../src/components/DtModal/DtModal.vue'

/**
 * 挂载打开状态的弹窗组件。
 * @param dirty 是否存在未提交更改
 * @param preventClose 是否阻止外部、按键与头部关闭操作
 */
function mountModal(dirty = false, preventClose = false) {
  return mount(DtModal, {
    props: { modelValue: true, title: '编辑数据源', dirty, preventClose },
    attachTo: document.body,
  })
}

/** 获取弹窗遮罩层元素。 */
function backdrop(): HTMLElement {
  const found = document.body.querySelector<HTMLElement>('.dt-modal__backdrop')
  if (found === null) throw new Error('弹窗没有遮罩')
  return found
}

/** 获取弹窗头部关闭按钮元素。 */
function closeButton(): HTMLButtonElement {
  const found =
    document.body.querySelector<HTMLButtonElement>('[aria-label="关闭"]')
  if (found === null) throw new Error('弹窗没有关闭按钮')
  return found
}

/** 在弹窗根节点派发 Escape 键按下事件。 */
function pressEscape(): void {
  document.body
    .querySelector('.dt-modal')
    ?.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
}

/**
 * 统计弹窗触发关闭事件的次数。
 * @param wrapper 已挂载的弹窗测试包装器
 */
function closedTimes(wrapper: ReturnType<typeof mountModal>): number {
  return (wrapper.emitted('update:modelValue') ?? []).length
}

/** 验证缓存页面停用时隐藏弹窗并在重新激活时保留输入。 */
it('缓存页停用时隐藏弹窗，再次激活保留输入内容', async () => {
  const visible = ref(true)
  const page = defineComponent({
    setup: () => () =>
      h(
        DtModal,
        {
          modelValue: true,
          title: '编辑数据源',
        },
        () => h('input', { value: '未保存的输入' }),
      ),
  })
  const host = defineComponent({
    setup: () => () => h(KeepAlive, () => (visible.value ? h(page) : null)),
  })
  const wrapper = mount(host, { attachTo: document.body })
  visible.value = false
  await nextTick()
  expect(document.querySelector<HTMLElement>('.dt-modal')?.style.display).toBe(
    'none',
  )
  visible.value = true
  await nextTick()
  expect(
    document.querySelector<HTMLElement>('.dt-modal')?.style.display,
  ).not.toBe('none')
  expect(
    document.querySelector<HTMLInputElement>('.dt-modal input')?.value,
  ).toBe('未保存的输入')
  wrapper.unmount()
})

/** 验证无未提交更改时的弹窗关闭行为。 */
describe('干净的弹窗', () => {
  /** 验证点击遮罩层直接关闭弹窗。 */
  it('点外面就关', () => {
    const wrapper = mountModal()

    backdrop().click()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  /** 验证输入法组词期间按 Escape 不关闭弹窗。 */
  it.each([
    ['isComposing', { isComposing: true }],
    ['keyCode 229', { keyCode: 229 }],
  ] as const)('输入法组词时（%s）的 Esc 归输入法，弹窗不关', (_name, init) => {
    const wrapper = mountModal()

    document.body
      .querySelector('.dt-modal')
      ?.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...init }),
      )
    const emitted = wrapper.emitted('update:modelValue')
    wrapper.unmount()

    expect(emitted).toBeUndefined()
  })

  /** 验证按 Escape 键直接关闭干净弹窗。 */
  it('按 Esc 就关', () => {
    const wrapper = mountModal()

    pressEscape()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  /** 验证点击头部关闭按钮直接关闭干净弹窗。 */
  it('点头部关闭按钮直接关', () => {
    const wrapper = mountModal()

    closeButton().click()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })
})

/** 验证存在未提交更改时的弹窗关闭拦截行为。 */
describe('填了一半的弹窗', () => {
  /** 验证点击遮罩层不关闭脏弹窗并给出提示。 */
  it('点外面不关，只提示——这条路径没有一次是故意的', async () => {
    const wrapper = mountModal(true)

    backdrop().click()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    expect(document.body.textContent).toContain('存在未提交的更改')
    wrapper.unmount()
  })

  /** 验证多次点击遮罩层仍不关闭脏弹窗。 */
  it('点第二次、第三次照样不关', async () => {
    const wrapper = mountModal(true)

    backdrop().click()
    backdrop().click()
    backdrop().click()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    wrapper.unmount()
  })

  /** 验证首次按 Escape 仅提示而不关闭脏弹窗。 */
  it('第一次 Esc 只提示', async () => {
    const wrapper = mountModal(true)

    pressEscape()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    expect(document.body.textContent).toContain('再次点击关闭或按 Esc')
    wrapper.unmount()
  })

  /** 验证提示显示后再次按 Escape 关闭脏弹窗。 */
  it('提示挂着之后再按一次 Esc 才真的关', async () => {
    const wrapper = mountModal(true)

    pressEscape()
    await nextTick()
    pressEscape()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  /** 验证首次点击头部关闭按钮仅展示提示条而不关闭脏弹窗。 */
  it('第一次点击头部关闭按钮只展示提示条不关闭', async () => {
    const wrapper = mountModal(true)

    closeButton().click()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    expect(document.body.textContent).toContain('存在未提交的更改')
    expect(document.body.textContent).toContain('再次点击关闭或按 Esc')
    wrapper.unmount()
  })

  /** 验证提示展示后再次点击头部关闭按钮确认关闭脏弹窗。 */
  it('提示展示后再次点击头部关闭按钮才关闭', async () => {
    const wrapper = mountModal(true)

    closeButton().click()
    await nextTick()
    closeButton().click()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  /** 验证弹窗重新打开后重置二次确认拦截状态。 */
  it('重开一次要重新拦一次，不许把上一次的「再按就丢」带过来', async () => {
    const wrapper = mountModal(true)
    pressEscape()
    await nextTick()

    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true })
    pressEscape()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    expect(document.body.textContent).toContain('存在未提交的更改')
    wrapper.unmount()
  })
})

/** 验证禁止关闭态下对遮罩、按键与头部关闭动作的统一拦截。 */
describe('禁止关闭的弹窗', () => {
  /** 验证禁用关闭时遮罩、Escape 与头部关闭均不触发关闭且头部关闭按钮禁用。 */
  it('preventClose 为真时拦截遮罩、Esc 与头部关闭且关闭按钮禁用', async () => {
    const wrapper = mountModal(false, true)
    const button = closeButton()

    expect(button.disabled).toBe(true)

    backdrop().click()
    pressEscape()
    pressEscape()
    button.click()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    wrapper.unmount()
  })

  /** 验证禁用关闭与未提交态并存时不关闭且不展示未提交提示条。 */
  it('preventClose 与 dirty 同为真时不关闭也不展示提示条', async () => {
    const wrapper = mountModal(true, true)

    backdrop().click()
    pressEscape()
    closeButton().click()
    await nextTick()

    expect(closedTimes(wrapper)).toBe(0)
    expect(document.body.querySelector('.dt-modal__guard')).toBeNull()
    wrapper.unmount()
  })

  /** 验证自定义头部插槽触发的关闭动作同样受 preventClose 拦截。 */
  it('自定义头部插槽调用 close 同样受 preventClose 拦截', async () => {
    const updates: boolean[] = []
    const host = defineComponent({
      components: { DtModal },
      /** 构造带自定义头部关闭按钮的测试宿主。 */
      setup() {
        return {
          /**
           * 记录弹窗派发的显示状态变更。
           * @param value 最新开关状态
           */
          onUpdate(value: boolean): void {
            updates.push(value)
          },
        }
      },
      template: `
        <DtModal
          :model-value="true"
          title="提交中"
          :prevent-close="true"
          @update:model-value="onUpdate"
        >
          <template #header="{ close }">
            <button type="button" class="custom-close" @click="close">
              关闭
            </button>
          </template>
        </DtModal>
      `,
    })
    const wrapper = mount(host, { attachTo: document.body })

    document.body.querySelector<HTMLButtonElement>('.custom-close')?.click()
    await nextTick()

    expect(updates).toEqual([])
    wrapper.unmount()
  })

  /** 验证解除 preventClose 后头部关闭按钮恢复可用并允许关闭。 */
  it('解除 preventClose 后关闭按钮恢复可用并允许关闭', async () => {
    const wrapper = mountModal(false, true)
    expect(closeButton().disabled).toBe(true)

    await wrapper.setProps({ preventClose: false })
    expect(closeButton().disabled).toBe(false)

    closeButton().click()

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })
})

/** 验证初始打开态挂载时的焦点移入与归还行为。 */
describe('以打开态挂载的弹窗', () => {
  /**
   * 聚焦触发元素后挂载打开态弹窗。
   * @param trigger 打开前的聚焦元素
   */
  function mountOpenFrom(trigger: HTMLElement) {
    trigger.focus()
    return mount(DtModal, {
      props: { modelValue: true, title: '批量编辑' },
      slots: { default: '<input class="field" />' },
      attachTo: document.body,
    })
  }

  /** 创建并挂载背景测试按钮。 */
  function backgroundButton(): HTMLButtonElement {
    const button = document.createElement('button')
    document.body.appendChild(button)
    return button
  }

  /** 验证打开后焦点进入弹窗面板内部。 */
  it('焦点进入弹窗，键盘事件才落得到 Esc 与焦点陷阱上', async () => {
    const button = backgroundButton()
    const wrapper = mountOpenFrom(button)
    await nextTick()
    const panel = document.body.querySelector('.dt-modal__panel')
    expect(panel?.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
    button.remove()
  })

  /** 验证父级卸载弹窗后焦点归还触发元素。 */
  it('由父级卸载时焦点归还给打开前的元素', async () => {
    const button = backgroundButton()
    const wrapper = mountOpenFrom(button)
    await nextTick()
    wrapper.unmount()
    expect(document.activeElement).toBe(button)
    button.remove()
  })
})

/** 验证弹窗入场、离场过渡与缓存停用隐藏行为。 */
describe('出现与离开的动效', () => {
  const realTransition = { stubs: { transition: false } }

  afterEach(() => {
    document.body.innerHTML = ''
  })

  /** 获取当前挂载的弹窗根节点元素。 */
  function root(): HTMLElement {
    const found = document.body.querySelector<HTMLElement>('.dt-modal')
    if (found === null) throw new Error('弹窗不在页面上')
    return found
  }

  /** 验证初始打开态挂载时触发入场过渡类。 */
  it('挂载时就开着的弹窗也播入场，否则 v-if 包着的弹窗全部直出', () => {
    const wrapper = mount(DtModal, {
      props: { modelValue: true, title: '编辑' },
      attachTo: document.body,
      global: realTransition,
    })
    expect(root().classList).toContain('dt-modal-enter-active')
    wrapper.unmount()
  })

  /** 验证关闭弹窗时触发离场过渡类。 */
  it('关闭时走离场，而不是立刻摘掉节点', async () => {
    const wrapper = mount(DtModal, {
      props: { modelValue: true, title: '编辑' },
      attachTo: document.body,
      global: realTransition,
    })
    await wrapper.setProps({ modelValue: false })
    expect(root().classList).toContain('dt-modal-leave-active')
    wrapper.unmount()
  })

  /** 验证缓存页停用时直接隐藏而不播放离场动效。 */
  it('页面被 KeepAlive 收起时不播离场，弹窗不许留在下一个页面上', async () => {
    const visible = ref(true)
    const page = defineComponent({
      setup: () => () => h(DtModal, { modelValue: true, title: '编辑' }),
    })
    const host = defineComponent({
      setup: () => () => h(KeepAlive, () => (visible.value ? h(page) : null)),
    })
    const wrapper = mount(host, {
      attachTo: document.body,
      global: realTransition,
    })
    visible.value = false
    await nextTick()
    expect(root().classList).not.toContain('dt-modal-leave-active')
    expect(root().style.display).toBe('none')
    wrapper.unmount()
  })
})

/** 验证焦点落回 body 时顶层弹窗的键盘接管契约。 */
describe('焦点掉到 body 上的弹窗', () => {
  /** 挂载包含输入字段的测试弹窗。 */
  function mountWithField() {
    return mount(DtModal, {
      props: { modelValue: true, title: '新建空调' },
      slots: { default: '<input class="field" />' },
      attachTo: document.body,
    })
  }

  /** 使当前聚焦元素失焦以模拟焦点落回 body。 */
  async function dropFocus(): Promise<void> {
    await nextTick()
    const active = document.activeElement
    if (active instanceof HTMLElement) active.blur()
    expect(document.activeElement).toBe(document.body)
  }

  /**
   * 在 body 上派发指定按键事件。
   * @param key 按键名称
   * @param shiftKey 是否同时按下 Shift 键
   */
  function pressOnBody(key: string, shiftKey = false): KeyboardEvent {
    const event = new KeyboardEvent('keydown', {
      key,
      shiftKey,
      bubbles: true,
      cancelable: true,
    })
    document.body.dispatchEvent(event)
    return event
  }

  /** 验证焦点在 body 上时 Escape 仍能关闭弹窗。 */
  it('Esc 照样关', async () => {
    const wrapper = mountWithField()
    await dropFocus()

    pressOnBody('Escape')

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
    wrapper.unmount()
  })

  /** 验证焦点在 body 上时 Tab 将焦点拉回弹窗内部。 */
  it('Tab 把焦点拉回弹窗，而不是跑到背后的页面上', async () => {
    const wrapper = mountWithField()
    await dropFocus()

    const event = pressOnBody('Tab')

    expect(event.defaultPrevented).toBe(true)
    const panel = document.body.querySelector('.dt-modal__panel')
    expect(panel?.contains(document.activeElement)).toBe(true)
    wrapper.unmount()
  })

  /** 验证多层弹窗叠加时仅顶层响应 Escape 键。 */
  it('叠着两层时只有最上面那层接 Esc', async () => {
    const lower = mountWithField()
    const upper = mount(DtModal, {
      props: { modelValue: true, title: '二次确认', layer: 'confirm' },
      attachTo: document.body,
    })
    await dropFocus()

    pressOnBody('Escape')

    expect(upper.emitted('update:modelValue')?.[0]).toEqual([false])
    expect(lower.emitted('update:modelValue')).toBeUndefined()
    upper.unmount()
    lower.unmount()
  })

  /** 验证关闭后不再响应 body 上派发的按键事件。 */
  it('关掉以后不再接 body 上的按键', async () => {
    const wrapper = mountWithField()
    await wrapper.setProps({ modelValue: false })
    await dropFocus()

    pressOnBody('Escape')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    wrapper.unmount()
  })
})
