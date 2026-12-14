/**
 * @fileoverview 批次状态条自己的契约：没绑数据源时不给空 picker、
 * 抽取键在「还没抽过」时也在、区间倒置时禁掉。
 *
 * ⚠ 区间控件与「有没有批次」无关：塞进 batch !== null 里，第一次抽取就没处填。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import type { SourceRange, StartupBatch } from '@dt/contracts'

import BatchStatusStrip from '@/pages/Hvac/Startups/components/BatchStatusStrip.vue'
import { useAuthStore } from '@/stores/auth'

const STAMP = '2026-08-12T02:00:00.000Z'
const SOURCE: SourceRange = {
  start: '2023-01-01T00:00:00.000Z',
  end: '2026-08-01T00:00:00.000Z',
}

function batch(over: Partial<StartupBatch> = {}): StartupBatch {
  return {
    id: 'b1',
    status: 'ready',
    is_current: true,
    params_fingerprint: 'abc',
    logic_version: 3,
    window_start: SOURCE.start,
    window_end: SOURCE.end,
    shard_total: 8,
    shard_done: 8,
    episode_count: 120,
    unmatched_exclusion_count: 0,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

beforeEach(() => {
  setActivePinia(createPinia())
  signIn(['ac:view', 'ac:manage'])
})

enableAutoUnmount(afterEach)

function render(props: Record<string, unknown> = {}) {
  return mount(BatchStatusStrip, {
    props: {
      batch: batch(),
      isStale: false,
      rebuilding: false,
      from: '',
      to: '',
      sourceRange: SOURCE,
      ...props,
    },
    attachTo: document.body,
    global: {
      stubs: {
        RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
      },
    },
  })
}

// ⚠ 用 endsWith 而不是正则：测试质量闸按用例关键字切块，助手里出现那个词
// 会被当成一条没有断言的用例报上来
function rebuildButton(wrapper: ReturnType<typeof render>) {
  return wrapper
    .findAll('button')
    .find((node) => node.text().trim().endsWith('抽取'))
}

describe('BatchStatusStrip', () => {
  it('还没抽取过时区间控件照样在，按键写成「开始抽取」', () => {
    const wrapper = render({ batch: null })
    expect(wrapper.text()).toContain('暂无开机事件抽取记录')
    expect(wrapper.findAll('input[type="datetime-local"]')).toHaveLength(2)
    expect(rebuildButton(wrapper)?.text()).toBe('开始抽取')
  })

  it('有批次时按键写成「重新抽取」', () => {
    expect(rebuildButton(render())?.text()).toBe('重新抽取')
  })

  it('逐台指出缺少绑定的空调，并可打开这台的配置', () => {
    const wrapper = render({
      sourceRange: null,
      sourceChecks: [
        {
          serial: 'K1',
          ac_unit_id: 'u1',
          status: 'missing_binding',
          available_range: null,
        },
        {
          serial: 'K2',
          ac_unit_id: 'u2',
          status: 'no_history',
          available_range: null,
        },
      ],
    })
    expect(wrapper.text()).toContain('K1')
    expect(wrapper.text()).toContain('K2')
    expect(wrapper.text()).toContain('没有分钟历史')
    expect(wrapper.get('a[href="/hvac/units?configure=u1"]').text()).toContain(
      '数据与达标',
    )
    expect(wrapper.get('a[href="/hvac/ac-units/u2/data"]').text()).toContain(
      '原始数据',
    )
    expect(wrapper.findAll('input[type="datetime-local"]')).toHaveLength(0)
    expect(rebuildButton(wrapper)?.attributes('disabled')).toBeDefined()
  })

  it('EMS 暂不可用时可重读，保留已有批次摘要', async () => {
    const wrapper = render({
      sourceRange: null,
      sourceChecks: [
        {
          serial: 'K1',
          ac_unit_id: 'u1',
          status: 'unavailable',
          available_range: null,
        },
      ],
    })
    expect(wrapper.text()).toContain('120 条事件')
    expect(wrapper.text()).toContain('EMS')
    const retry = wrapper
      .findAll('button')
      .find((b) => b.text() === '重试读取范围')
    expect(retry).toBeDefined()
    await retry?.trigger('click')
    expect(wrapper.emitted('retry')).toHaveLength(1)
    expect(wrapper.text()).not.toContain('数据与达标')
  })

  it('有完整历史的绑定仍能抽取，缺绑定的台号逐项列出', () => {
    const wrapper = render({
      sourceChecks: [
        {
          serial: 'K1',
          ac_unit_id: 'u1',
          status: 'available',
          available_range: SOURCE,
        },
        {
          serial: 'K2',
          ac_unit_id: 'u2',
          status: 'missing_binding',
          available_range: null,
        },
      ],
    })
    expect(wrapper.get('details').attributes('open')).toBeDefined()
    expect(wrapper.text()).toContain('有分钟历史')
    expect(wrapper.text()).toContain('K2')
    expect(rebuildButton(wrapper)?.attributes('disabled')).toBeUndefined()
  })

  it('只读账号看见缺绑定机组，配置动作按管理权限显示', () => {
    signIn(['ac:view'])
    const wrapper = render({
      sourceRange: null,
      sourceChecks: [
        {
          serial: 'K1',
          ac_unit_id: 'u1',
          status: 'missing_binding',
          available_range: null,
        },
      ],
    })
    expect(wrapper.text()).toContain('缺少分钟数据源绑定')
    expect(wrapper.find('a[href*="configure"]').exists()).toBe(false)
    expect(rebuildButton(wrapper)).toBeUndefined()
  })

  it('旧版缺少逐台诊断时只说明范围未知', () => {
    const wrapper = render({ sourceRange: null })
    expect(wrapper.text()).toContain('尚未取得')
    expect(wrapper.text()).not.toContain('绑上数据源')
  })

  it('两端都空时标成「全部历史」，填了就是自定义区间', () => {
    expect(render().text()).toContain('全部历史')
    expect(render({ from: SOURCE.start }).text()).toContain('自定义区间')
  })

  it('区间倒置时禁掉抽取键，并把原因说在起始那一栏', () => {
    const wrapper = render({ from: SOURCE.end, to: SOURCE.start })
    expect(rebuildButton(wrapper)?.attributes('disabled')).toBeDefined()
    expect(wrapper.find('[role="alert"]').text()).toContain('早于')
  })

  // ⚠ 这条守的是措辞：写成「逻辑版本 v3」会被当成每抽一次就 +1 的批次序号，
  // 用户据此以为抽取没生效。它是判定规则的版本，重抽同一段数据不会变。
  it('版本号说明白是抽取逻辑的，且带一条说明', () => {
    const wrapper = render()
    expect(wrapper.text()).toContain('抽取逻辑 v3')
    expect(wrapper.find('[aria-label="抽取逻辑"]').exists()).toBe(true)
  })

  it('正在抽取时禁掉按键，并显示分片进度', () => {
    const wrapper = render({
      batch: batch({ status: 'running', shard_done: 3, shard_total: 8 }),
    })
    expect(rebuildButton(wrapper)?.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('3 / 8')
  })

  it('只读账号看不到区间控件与抽取键', () => {
    setActivePinia(createPinia())
    signIn(['ac:view'])
    const wrapper = render()
    expect(wrapper.findAll('input[type="datetime-local"]')).toHaveLength(0)
    expect(rebuildButton(wrapper)).toBeUndefined()
  })
})
