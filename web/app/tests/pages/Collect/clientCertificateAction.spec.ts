/** @fileoverview 客户端证书的下载字节、核验信息与重开弹窗后的状态隔离。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { CollectClientCertificate } from '@dt/contracts'
import { useConfirm } from '@dt/ui'

import { BizError } from '@/api/client'
import * as collect from '@/api/collect'
import ClientCertificateAction from '@/pages/Collect/components/ClientCertificateAction.vue'
import * as clipboard from '@/utils/clipboard'
import * as files from '@/utils/downloadJson'
import { formatDateTime } from '@/utils/datetime'

const certificate: CollectClientCertificate = {
  can_replace: true,
  subject: 'CN=Collector <verified>',
  issuer: 'CN=Site CA',
  application_uri: 'urn:plant:collector',
  not_valid_before: '2026-01-10T00:00:00.000Z',
  not_valid_after: '2027-01-10T00:00:00.000Z',
  sha256: '2e24ac9eb90a6e49a6c1c031b722f4abb7218559f264347e8bcb820905a2365e',
  certificate_der: 'MIIB/w==',
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-14T00:00:00Z'))
})
afterEach(() => {
  useConfirm().resolve(false)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** 挂载客户端证书操作组件。 */
function render() {
  return mount(ClientCertificateAction, {
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
}

/**
 * 点击指定文案的按钮并等待异步更新。
 * @param view 组件挂载包装器
 * @param text 按钮显示文案
 */
async function click(view: VueWrapper, text: string) {
  const button = view.findAll('button').find((item) => item.text() === text)
  if (!button) throw new Error(`找不到按钮 ${text}`)
  await button.trigger('click')
  await flushPromises()
}

/** 验证展示证书信息、复制指纹并下载对应 DER 字节。 */
it('展示当前应用身份并直接下载与指纹对应的原始 DER 字节', async () => {
  const read = vi
    .spyOn(collect, 'readOpcuaClientCertificate')
    .mockResolvedValue(certificate)
  const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true)
  const save = vi.spyOn(files, 'downloadBytes').mockImplementation(() => {})
  const view = render()
  await click(view, '客户端证书')
  const content = view.text()
  expect(content).toContain(certificate.subject)
  expect(content).toContain(certificate.issuer)
  expect(content).toContain(certificate.application_uri)
  expect(content).toContain(certificate.sha256)
  expect(content).toContain(formatDateTime(certificate.not_valid_before))
  expect(content).toContain(formatDateTime(certificate.not_valid_after))
  expect(content).toContain('有效期内')
  expect(content).not.toContain(certificate.certificate_der)
  await click(view, '复制指纹')
  expect(copy).toHaveBeenCalledWith(certificate.sha256)
  await click(view, '下载 DER 证书')
  const [blob, name] = save.mock.calls[0] ?? []
  expect(name).toBe('opcua-client-2e24ac9eb90a.der')
  expect(blob?.type).toBe('application/pkix-cert')
  expect(await blob?.arrayBuffer()).toEqual(
    new Uint8Array([48, 130, 1, 255]).buffer,
  )
  expect(read).toHaveBeenCalledOnce()
})

/** 验证重新读取失败时清理旧证书并支持重试与空状态重读。 */
it('重新读取失败时移除旧下载并支持重试，未生成时可以重新读取', async () => {
  vi.spyOn(collect, 'readOpcuaClientCertificate')
    .mockResolvedValueOnce(certificate)
    .mockRejectedValueOnce(new BizError(51101, '采集器没有答复', 503, 'trace'))
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce({ ...certificate, subject: 'CN=New' })
  const view = render()
  await click(view, '客户端证书')
  await click(view, '重新读取')
  expect(view.text()).toContain('采集器没有答复')
  expect(view.text()).not.toContain('下载 DER 证书')
  expect(view.text()).not.toContain(certificate.sha256)
  await click(view, '重试')
  expect(view.text()).toContain('尚未创建客户端证书')
  await click(view, '重新读取')
  expect(view.text()).toContain('CN=New')
})

/** 验证关闭弹窗取消在途请求且过期响应不覆盖新结果。 */
it('关闭弹窗取消请求，延迟响应不能覆盖重开的证书', async () => {
  let finish: ((value: CollectClientCertificate) => void) | undefined
  const late = new Promise<CollectClientCertificate>((resolve) => {
    finish = resolve
  })
  const read = vi
    .spyOn(collect, 'readOpcuaClientCertificate')
    .mockReturnValueOnce(late)
    .mockResolvedValueOnce(certificate)
  const view = render()
  await click(view, '客户端证书')
  expect(view.text()).not.toContain('下载 DER 证书')
  await click(view, '关闭')
  expect(read.mock.calls[0]?.[0].aborted).toBe(true)
  await click(view, '客户端证书')
  if (!finish) throw new Error('请求未发出')
  finish({ ...certificate, subject: 'CN=Old' })
  await flushPromises()
  expect(view.text()).toContain(certificate.subject)
  expect(view.text()).not.toContain('CN=Old')
})

/** 验证按当前时间展示证书未生效或已过期状态。 */
it.each([
  ['2025-12-10', '尚未生效'],
  ['2027-02-10', '已过期'],
])('在 %s 显示证书状态 %s', async (time, expected) => {
  vi.setSystemTime(new Date(time))
  vi.spyOn(collect, 'readOpcuaClientCertificate').mockResolvedValue(certificate)
  const view = render()
  await click(view, '客户端证书')
  expect(view.text()).toContain(expected)
})

/** 验证仅在用户点击创建后签发并提供下载。 */
it('只有用户点击创建才签发，成功后可下载同一份证书', async () => {
  vi.spyOn(collect, 'readOpcuaClientCertificate').mockResolvedValue(null)
  const create = vi
    .spyOn(collect, 'createOpcuaClientCertificate')
    .mockResolvedValue(certificate)
  const view = render()
  await click(view, '客户端证书')
  expect(create).not.toHaveBeenCalled()
  expect(view.text()).not.toContain('更换证书')
  await click(view, '创建客户端证书')
  expect(create).toHaveBeenCalledOnce()
  expect(view.text()).toContain(certificate.sha256)
  expect(view.text()).toContain('下载 DER 证书')
  expect(view.text()).not.toContain('创建客户端证书')
})

/** 验证更换证书需要二次确认且按已查看指纹执行替换。 */
it('换证须二次确认，取消保留原指纹，确认后只替换已查看的版本', async () => {
  vi.spyOn(collect, 'readOpcuaClientCertificate').mockResolvedValue(certificate)
  const replace = vi
    .spyOn(collect, 'replaceOpcuaClientCertificate')
    .mockResolvedValue({ ...certificate, sha256: 'b'.repeat(64) })
  const view = render()
  const confirm = useConfirm()
  await click(view, '客户端证书')
  await click(view, '更换证书')
  expect(confirm.pending.value?.danger).toBe(true)
  expect(confirm.pending.value?.message).toContain('重新信任')
  expect(confirm.pending.value?.message).toContain(
    certificate.sha256.slice(0, 12),
  )
  expect(replace).not.toHaveBeenCalled()
  confirm.resolve(false)
  await flushPromises()
  expect(view.text()).toContain(certificate.sha256)
  expect(replace).not.toHaveBeenCalled()
  await click(view, '更换证书')
  confirm.resolve(true)
  await flushPromises()
  expect(replace).toHaveBeenCalledExactlyOnceWith(
    certificate.sha256,
    expect.any(AbortSignal),
  )
  expect(view.text()).toContain('b'.repeat(64))
  expect(view.text()).not.toContain(certificate.sha256)
})

/** 验证外部挂载证书仅支持下载而禁止替换。 */
it('手工挂载证书只能下载，不能覆盖', async () => {
  vi.spyOn(collect, 'readOpcuaClientCertificate').mockResolvedValue({
    ...certificate,
    can_replace: false,
  })
  const view = render()
  await click(view, '客户端证书')
  expect(view.text()).toContain('部署管理员')
  expect(view.text()).not.toContain('更换证书')
  expect(view.text()).toContain('下载 DER 证书')
})

/** 验证换证冲突时改为重新读取且重试不重复发起换证。 */
it('换证冲突时强制重新读取，重试不会再次发起换证', async () => {
  vi.spyOn(collect, 'readOpcuaClientCertificate')
    .mockResolvedValueOnce(certificate)
    .mockResolvedValueOnce({ ...certificate, sha256: 'd'.repeat(64) })
  const replace = vi
    .spyOn(collect, 'replaceOpcuaClientCertificate')
    .mockRejectedValue(new BizError(41118, '客户端证书已变化', 409, 'trace'))
  const view = render()
  await click(view, '客户端证书')
  await click(view, '更换证书')
  useConfirm().resolve(true)
  await flushPromises()
  expect(view.text()).toContain('客户端证书已变化')
  expect(view.text()).not.toContain('下载 DER 证书')
  await click(view, '重试')
  expect(replace).toHaveBeenCalledOnce()
  expect(view.text()).toContain('d'.repeat(64))
})

/** 验证签发证书进行中禁用操作按钮并阻止通过关闭动作退出弹窗。 */
it('签发证书进行中禁用重读与关闭按钮，且阻止遮罩、Esc 与头部关闭', async () => {
  const read = vi
    .spyOn(collect, 'readOpcuaClientCertificate')
    .mockResolvedValueOnce(null)
  let finish: ((value: CollectClientCertificate) => void) | undefined
  vi.spyOn(collect, 'createOpcuaClientCertificate').mockImplementation(
    () =>
      new Promise<CollectClientCertificate>((resolve) => {
        finish = resolve
      }),
  )
  const view = render()
  await click(view, '客户端证书')
  await click(view, '创建客户端证书')

  expect(view.text()).toContain('正在签发客户端证书')
  const reloadBtn = view
    .findAll('button')
    .find((item) => item.text() === '重新读取')
  const footerCloseBtn = view
    .findAll('button')
    .find((item) => item.text() === '关闭')
  const headerCloseBtn = view.get('button[aria-label="关闭"]')
  expect(reloadBtn?.attributes('disabled')).toBeDefined()
  expect(footerCloseBtn?.attributes('disabled')).toBeDefined()
  expect(headerCloseBtn.attributes('disabled')).toBeDefined()

  await reloadBtn?.trigger('click')
  await view.get('.dt-modal__backdrop').trigger('click')
  await view.get('.dt-modal').trigger('keydown', { key: 'Escape' })
  await flushPromises()
  expect(read).toHaveBeenCalledTimes(1)
  expect(view.find('.dt-modal').exists()).toBe(true)

  finish?.(certificate)
  await flushPromises()
  expect(view.text()).toContain(certificate.sha256)
  expect(
    view.get('button[aria-label="关闭"]').attributes('disabled'),
  ).toBeUndefined()
})
