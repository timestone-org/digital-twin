// @vitest-environment jsdom
/** @fileoverview 顶栏返回入口的浏览器历史契约。 */
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { createRouter, createWebHistory } from 'vue-router'

import AppTopbar from '@/components/layout/AppTopbar.vue'

enableAutoUnmount(afterEach)

const origin = '/origin?folder=selected#item'
const details = '/details'
const fallback = '/list'

function makeRouter(start: string) {
  window.history.replaceState(null, '', '/ai' + start)
  const page = { render: () => null }
  return createRouter({
    history: createWebHistory('/ai/'),
    routes: ['/origin', details, fallback].map((path) => ({
      path,
      component: page,
    })),
  })
}

it('点击顶栏返回会后退至真实来路，浏览器前进能重新打开详情', async () => {
  const router = makeRouter(origin)
  try {
    await router.push(origin)
    await router.push(details)
    const wrapper = mount(AppTopbar, {
      props: { backTo: fallback, backLabel: '返回列表' },
      global: { plugins: [router] },
    })

    await wrapper.get('header a').trigger('click')
    await expect.poll(() => router.currentRoute.value.fullPath).toBe(origin)
    expect(window.location.pathname).toBe('/ai/origin')

    router.forward()
    await expect.poll(() => router.currentRoute.value.fullPath).toBe(details)
    expect(wrapper.get('a').attributes('href')).toBe('/ai' + origin)
    expect(wrapper.get('a').attributes('aria-label')).toBe('返回')
  } finally {
    router.options.history.destroy()
  }
})

it('直接打开详情时以原列表为返回目标', async () => {
  const router = makeRouter(details)
  try {
    await router.push(details)
    const wrapper = mount(AppTopbar, {
      props: { backTo: fallback, backLabel: '返回列表' },
      global: { plugins: [router] },
    })

    expect(wrapper.get('a').attributes('aria-label')).toBe('返回列表')
    expect(wrapper.get('a').attributes('href')).toBe('/ai' + fallback)
    await wrapper.get('a').trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(fallback)
  } finally {
    router.options.history.destroy()
  }
})
