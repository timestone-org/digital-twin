/** @fileoverview 客户端证书的下载字节、核验信息与重开弹窗后的状态隔离。 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { CollectClientCertificate } from '@dt/contracts'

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
  vi.restoreAllMocks()
  vi.useRealTimers()
})

function render() {
  return mount(ClientCertificateAction, {
    attachTo: document.body,
    global: { stubs: { teleport: true } },
  })
}

async function click(view: VueWrapper, text: string) {
  const button = view.findAll('button').find((item) => item.text() === text)
  if (!button) throw new Error(`找不到按钮 ${text}`)
  await button.trigger('click')
  await flushPromises()
}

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
  expect(view.text()).toContain('尚未生成客户端证书')
  await click(view, '重新读取')
  expect(view.text()).toContain('CN=New')
})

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
