/** @fileoverview 紧凑导航的开合、菜单内操作与路由切换行为。 */
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import AppCompactNav from '@/components/layout/AppCompactNav.vue'

const path = ref('/')
vi.mock('vue-router', () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useRoute: () => ({
    get path() {
      return path.value
    },
  }),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  localStorage.clear()
  path.value = '/'
})
afterEach(() => vi.restoreAllMocks())

function render() {
  return mount(AppCompactNav, { global: { stubs: { teleport: true } } })
}

it('紧凑导航触发器仅显示图标，不渲染可见文字，并保留无障碍名称', () => {
  const wrapper = render()
  const trigger = wrapper.get('[aria-label="打开主导航"]')

  expect(trigger.classes()).toContain('dt-btn--icon-only')
  expect(trigger.find('.dt-icon').exists()).toBe(true)
  expect(trigger.find('.dt-btn__label').exists()).toBe(false)
})

it('紧凑导航展开为侧边抽屉', async () => {
  const wrapper = render()
  await wrapper.get('[aria-label="打开主导航"]').trigger('click')
  const drawer = wrapper.get('.dt-modal--drawer')
  expect(drawer.get('[role="dialog"]').attributes('aria-label')).toBe('主导航')
  expect(drawer.get('nav').attributes('aria-label')).toBe('主导航')
  expect(drawer.get('aside a[aria-label="返回工作台"]').text()).toBe('数字孪生')
  expect(drawer.find('.dt-modal__title').exists()).toBe(false)
  await drawer.get('[aria-label="关闭"]').trigger('click')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

it('点击导航链接关闭菜单，点击菜单空白不关闭', async () => {
  const wrapper = render()
  await wrapper.get('[aria-label="打开主导航"]').trigger('click')
  await wrapper.get('aside').trigger('click')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
  await wrapper.get('nav a[href="/"]').trigger('click')
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

it('路由变化关闭菜单', async () => {
  const wrapper = render()
  await wrapper.get('[aria-label="打开主导航"]').trigger('click')
  path.value = '/profile'
  await wrapper.vm.$nextTick()
  expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
})

it('返回缓存的工作页时菜单保持收起', async () => {
  const active = ref(true)
  const host = defineComponent({
    setup: () => () =>
      h(KeepAlive, () => (active.value ? h(AppCompactNav) : null)),
  })
  const wrapper = mount(host, { global: { stubs: { teleport: true } } })
  await wrapper.get('[aria-label="打开主导航"]').trigger('click')
  active.value = false
  await nextTick()
  active.value = true
  await nextTick()
  expect(
    wrapper.get('[aria-label="打开主导航"]').attributes('aria-expanded'),
  ).toBe('false')
})
