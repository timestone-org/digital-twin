/**
 * @fileoverview 签发弹窗与明文回执弹窗。
 *
 * ⚠ 这里守的是密钥这套东西唯一不可挽回的一步：明文只回一次。它要么当场被
 * 完整摆出来、能一键抄走，要么就永远没了——做成一条会自己消失的 toast，
 * 用户就失去了那唯一一次机会。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'

import { DtToastHost, useToast } from '@dt/ui'

import * as apiKeys from '@/api/apiKeys'
import * as admin from '@/api/admin'
import IssueKeyDialog from '@/pages/System/ApiKeys/components/IssueKeyDialog.vue'
import SecretRevealDialog from '@/pages/System/ApiKeys/components/SecretRevealDialog.vue'
import * as clipboard from '@/utils/clipboard'

const SECRET = 'dtk_a1b2c3d4_head_middle_tail'

function listItem(over: Record<string, unknown> = {}) {
  return {
    id: 'u1',
    username: 'svc-third-party',
    email: 'svc@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    role: { id: 'r1', name: 'viewer', description: null, is_builtin: true },
    direct_permission_count: 0,
    ...over,
  } as never
}

function issuedKey() {
  return {
    api_key: {
      id: 'k1',
      user_id: 'u1',
      name: 'XX系统写点位',
      prefix: 'a1b2c3d4',
      is_active: true,
      expires_at: null,
      last_used_at: null,
      revoked_at: null,
      created_at: '2026-08-14T00:00:00.000Z',
    },
    secret: SECRET,
  } as never
}

enableAutoUnmount(afterEach)

afterEach(() => {
  useToast().clear()
  vi.restoreAllMocks()
})

/** 按可见文案点弹窗里的按钮。DtModal teleport 在 body 上。 */
async function clickByText(text: string): Promise<void> {
  const button = [...document.querySelectorAll('button')].find((node) =>
    node.textContent?.trim().includes(text),
  )
  button?.click()
  await flushPromises()
}

/** 往弹窗里的输入框打字。⚠ DtModal teleport 在 body 上，wrapper.find 找不到。 */
async function typeInInput(placeholder: string, value: string): Promise<void> {
  const input = document.querySelector<HTMLInputElement>(
    `input[placeholder="${placeholder}"]`,
  )
  if (input === null)
    throw new Error(`没有 placeholder 为「${placeholder}」的输入框`)
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await flushPromises()
}

/** 在第 n 个 DtSelect 里点一个选项。 */
async function pickInSelect(index: number, label: string): Promise<void> {
  const triggers = [...document.querySelectorAll('.dt-select__trigger')]
  ;(triggers[index] as HTMLElement | undefined)?.click()
  await flushPromises()
  const option = [...document.querySelectorAll('.dt-select-menu__item')].find(
    (node) => node.textContent?.trim() === label,
  )
  option?.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await flushPromises()
}

describe('签发弹窗', () => {
  beforeEach(() => {
    vi.spyOn(apiKeys, 'issueApiKey').mockResolvedValue(issuedKey())
    vi.spyOn(admin, 'listUsers').mockResolvedValue({
      page: 1,
      size: 200,
      total: 1,
      items: [listItem({ direct_permission_count: 2 })],
    })
  })

  it('支持目录翻页和服务端检索，清除检索后第 201 个账号仍可回显', async () => {
    const late = listItem({
      id: 'u201',
      username: 'tail-201',
      direct_permission_count: 2,
    })
    const search = vi.spyOn(admin, 'listUsers').mockImplementation((query) => {
      const page = query.page ?? 1
      const size = query.size ?? 200
      const found = query.q
        ? [late]
        : [
            ...Array.from({ length: 200 }, (_, i) =>
              listItem({ id: String(i), username: 'user-' + i }),
            ),
            late,
          ]
      return Promise.resolve({
        page,
        size,
        total: found.length,
        items: found.slice((page - 1) * size, page * size),
      })
    })
    mount(IssueKeyDialog, { props: { modelValue: true } })
    await clickByText('请选择归属账号')
    await clickByText('加载更多')
    expect(search.mock.calls.some(([q]) => q.page === 2)).toBe(true)
    await typeInInput('搜索账号名称或标识', 'tail-201')
    await vi.waitFor(() =>
      expect(search.mock.calls.some(([q]) => q.q === 'tail-201')).toBe(true),
    )
    const option = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((o) => o.textContent?.includes('tail-201'))
    if (!option) throw new Error('第 201 个账号不可选')
    option.click()
    await flushPromises()
    await clickByText('tail-201（viewer）')
    expect(document.querySelector('[role="combobox"]')?.textContent).toContain(
      'tail-201',
    )
    expect(document.body.textContent).toContain('2 条直权')
  })

  it('新检索忽略旧查询迟到响应，失败后可在原弹窗重试', async () => {
    const first = listItem({ id: 'first', username: '已过期账号' })
    const last = listItem({ id: 'last', username: '当前账号' })
    const ok = (items: ReturnType<typeof listItem>[]) => ({
      page: 1,
      size: 200,
      total: items.length,
      items,
    })
    let reply: (() => void) | undefined
    let failed = false
    const lookup = vi.mocked(admin.listUsers).mockImplementation((input) => {
      if (input.q === 'first')
        return new Promise((resolve) => {
          reply = () => resolve(ok([first]))
        })
      if (input.q === 'last' && !failed) {
        failed = true
        return Promise.reject(new Error('临时不可用'))
      }
      return Promise.resolve(ok(input.q === 'last' ? [last] : []))
    })
    mount(IssueKeyDialog, { props: { modelValue: true } })
    await clickByText('请选择归属账号')
    await typeInInput('搜索账号名称或标识', 'first')
    await vi.waitFor(() => expect(reply).toBeDefined())
    await typeInInput('搜索账号名称或标识', 'last')
    await vi.waitFor(() =>
      expect(document.body.textContent).toContain('重新读取'),
    )
    expect(lookup.mock.calls.find(([q]) => q.q === 'first')?.[1]?.aborted).toBe(
      true,
    )
    await clickByText('重新读取')
    reply?.()
    await flushPromises()
    const choices = [...document.querySelectorAll('[role="option"]')].map(
      (el) => el.textContent?.trim(),
    )
    expect(choices).toEqual(['当前账号（viewer）'])
  })

  it('把归属账号的权限摊开说——不让人凭账号名猜这把钥匙能开哪些门', async () => {
    mount(IssueKeyDialog, {
      props: {
        modelValue: true,
      },
    })
    await flushPromises()
    await pickInSelect(0, 'svc-third-party（viewer）')
    expect(document.body.textContent).toContain('角色「viewer」的全部权限')
    expect(document.body.textContent).toContain('2 条直权')
  })

  it('没选账号或没填用途就提交，当场拦下且不发请求', async () => {
    mount(IssueKeyDialog, { props: { modelValue: true } })
    await flushPromises()
    await clickByText('签发')
    expect(apiKeys.issueApiKey).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('请选择归属账号并填写用途')
  })

  it('默认一年；选「永不过期」才发 null——它得是主动选的', async () => {
    mount(IssueKeyDialog, {
      props: { modelValue: true },
    })
    await flushPromises()
    await pickInSelect(0, 'svc-third-party（viewer）')
    await typeInInput('例如：生产系统点位写入', 'XX系统写点位')
    await pickInSelect(1, '永不过期')
    await clickByText('签发')
    expect(apiKeys.issueApiKey).toHaveBeenCalledWith({
      user_id: 'u1',
      name: 'XX系统写点位',
      expires_in_days: null,
    })
    expect(document.body.textContent).toContain('永久密钥可用于页面嵌入')
    expect(document.body.textContent).toContain('泄露后请立即吊销')
  })

  it('签发成功后把明文交给上层，并关掉自己', async () => {
    const wrapper = mount(IssueKeyDialog, {
      props: { modelValue: true },
    })
    await flushPromises()
    await pickInSelect(0, 'svc-third-party（viewer）')
    await typeInInput('例如：生产系统点位写入', 'XX系统写点位')
    await clickByText('签发')
    expect(wrapper.emitted('issued')?.[0]).toEqual([
      { name: 'XX系统写点位', secret: SECRET },
    ])
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
  })
})

describe('明文回执弹窗', () => {
  it('完整摆出明文，并说清关掉就没了', async () => {
    mount(SecretRevealDialog, {
      props: { issued: { name: 'XX系统写点位', secret: SECRET } },
    })
    await flushPromises()
    expect(document.body.textContent).toContain(SECRET)
    expect(document.body.textContent).toContain('遗失后需吊销并重新签发')
  })

  it('示例里把密钥直接放进 Bearer——不需要登录、不需要刷新循环', async () => {
    mount(SecretRevealDialog, {
      props: { issued: { name: 'XX系统写点位', secret: SECRET } },
    })
    await flushPromises()
    expect(document.body.textContent).toContain(
      `Authorization: Bearer ${SECRET}`,
    )
  })

  it('明示 iframe 可用永久密钥，并告知 HTTP 明文风险', async () => {
    mount(SecretRevealDialog, {
      props: { issued: { name: 'XX系统写点位', secret: SECRET } },
    })
    await flushPromises()
    expect(document.body.textContent).toContain('iframe 嵌入')
    expect(document.body.textContent).toContain('时密钥将以明文传输')
    expect(document.body.textContent).toContain(
      '永久密钥不会自动过期，泄露后请立即吊销',
    )
  })

  it('点遮罩不关窗——密钥只此一次，误点就永远丢了', async () => {
    const wrapper = mount(SecretRevealDialog, {
      props: { issued: { name: 'XX系统写点位', secret: SECRET } },
    })
    await flushPromises()
    document.querySelector<HTMLElement>('.dt-modal__backdrop')?.click()
    await flushPromises()
    expect(wrapper.emitted('close')).toBeUndefined()
    await clickByText('我已保存密钥')
    expect(wrapper.emitted('close')).toHaveLength(1)
  })

  it('复制走 copyText——现场是纯 HTTP，navigator.clipboard 在那里不存在', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
    mount(SecretRevealDialog, {
      props: { issued: { name: 'XX系统写点位', secret: SECRET } },
    })
    mount(DtToastHost)
    await flushPromises()
    await clickByText('复制')
    expect(copy).toHaveBeenCalledWith(SECRET)
  })

  it('复制失败时告诉人手动选中，而不是假装成功', async () => {
    vi.spyOn(clipboard, 'copyText').mockResolvedValue(false)
    mount(SecretRevealDialog, {
      props: { issued: { name: 'XX系统写点位', secret: SECRET } },
    })
    mount(DtToastHost)
    await flushPromises()
    await clickByText('复制')
    expect(document.body.textContent).toContain('请手动复制')
  })
})
