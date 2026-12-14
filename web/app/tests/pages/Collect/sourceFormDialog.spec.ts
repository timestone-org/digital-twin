/**
 * @fileoverview 数据源表单的行为契约。
 *
 * ⚠ 三条口径最要紧：
 * 1. 安全模式/安全策略写进 `options_json` 的两个固定键，且不覆盖其余连接参数。
 * 2. 口令三态：不填=不带字段、填了=改、勾清空=显式 null。
 * 3. 编辑态不许改编码——它是身份，改了历史断成两段。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type {
  CollectCertificateDiscovery,
  CollectProtocol,
  CollectSource,
  CollectSourceCreateInput,
  CollectSourceUpdateInput,
} from '@dt/contracts'
import { DtNumberInput } from '@dt/ui'

import * as collectApi from '@/api/collect'
import { BizError } from '@/api/client'
import SourceFormDialog from '@/pages/Collect/components/SourceFormDialog.vue'

const clientCertificate = {
  subject: 'CN=Collector',
  issuer: 'CN=Collector',
  application_uri: 'urn:site:collector',
  not_valid_before: '2020-01-01T00:00:00Z',
  not_valid_after: '2099-01-01T00:00:00Z',
  sha256: 'd'.repeat(64),
  certificate_der: 'MIIB/w==',
  can_replace: true,
}

function source(): CollectSource {
  return {
    id: 's1',
    name: '一号车间 PLC',
    code: 'plant1',
    description: '车间主 PLC',
    protocol: 'opcua',
    endpoint: 'opc.tcp://10.0.0.2:4840',
    username: 'operator',
    has_credential: true,
    options_json: {
      security_mode: 'None',
      security_policy: 'None',
      cert_path: '/etc/certs/plc.pem',
    },
    read_mode: 'subscribe',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 0,
    live_point_limit: 1000,
    runtime: {
      state: 'online',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: 'c1',
      updated_at: null,
    },
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
  }
}

async function render(
  target: CollectSource | null,
  fixedProtocol: CollectProtocol = target?.protocol ?? 'opcua',
): Promise<VueWrapper> {
  const wrapper = mount(SourceFormDialog, {
    props: { modelValue: true, source: target, fixedProtocol },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}

async function fill(
  wrapper: VueWrapper,
  placeholder: string,
  value: string,
): Promise<void> {
  const input = wrapper
    .findAll('input')
    .find((one) => one.attributes('placeholder')?.includes(placeholder))
  if (input === undefined)
    throw new Error(`没有占位符「${placeholder}」的输入框`)
  await input.setValue(value)
}

async function submit(wrapper: VueWrapper, label: string): Promise<void> {
  const button = wrapper.findAll('button').find((one) => one.text() === label)
  if (button === undefined) throw new Error(`没有按钮「${label}」`)
  await button.trigger('click')
  await flushPromises()
}

function createdPayload(wrapper: VueWrapper): CollectSourceCreateInput {
  const emitted = wrapper.emitted('create')
  if (emitted === undefined) throw new Error('没有抛出 create')
  return emitted[0]?.[0] as CollectSourceCreateInput
}

function updatedPayload(wrapper: VueWrapper): CollectSourceUpdateInput {
  const emitted = wrapper.emitted('update')
  if (emitted === undefined) throw new Error('没有抛出 update')
  return emitted[0]?.[0] as CollectSourceUpdateInput
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  document.body.innerHTML = ''
  vi.spyOn(collectApi, 'readOpcuaClientCertificate').mockResolvedValue(
    clientCertificate,
  )
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('新建', () => {
  it('固定 opcua 协议，安全两键并进 options_json', async () => {
    const wrapper = await render(null)
    await fill(wrapper, '1号生产线', '二号线')
    await fill(wrapper, 'opc.tcp://host:4840', 'opc.tcp://10.0.0.9:4840')
    await fill(wrapper, 'plant1_plc', 'line2')
    await submit(wrapper, '创建')

    const payload = createdPayload(wrapper)
    expect(payload.protocol).toBe('opcua')
    expect(payload.code).toBe('line2')
    expect(collectApi.readOpcuaClientCertificate).not.toHaveBeenCalled()
    expect(payload.options_json).toEqual({
      security_mode: 'None',
      security_policy: 'None',
    })
    // 没填的可选项不带字段，而不是发一个空串
    expect(payload.credential).toBeUndefined()
    expect(payload.username).toBeUndefined()
  })

  it('⚠ 编码不合法时拦下来，不发一个后端注定 422 的请求', async () => {
    const wrapper = await render(null)
    await fill(wrapper, '1号生产线', '二号线')
    await fill(wrapper, 'opc.tcp://host:4840', 'opc.tcp://10.0.0.9:4840')
    await fill(wrapper, 'plant1_plc', '中文编码')
    await submit(wrapper, '创建')

    expect(wrapper.emitted('create')).toBeUndefined()
    expect(wrapper.text()).toContain('编码只能用')
  })

  it('Modbus TCP 默认只读轮询且先以停用状态保存', async () => {
    const wrapper = await render(null, 'modbus_tcp')
    await fill(wrapper, 'Modbus 网关', '二号线 PLC')
    await fill(wrapper, 'modbus.tcp://host:502', 'modbus.tcp://10.0.0.9:502')
    await fill(wrapper, 'plant1_plc', 'line2_modbus')
    await submit(wrapper, '创建')

    const payload = createdPayload(wrapper)
    expect(payload).toMatchObject({
      protocol: 'modbus_tcp',
      read_mode: 'poll',
      is_enabled: false,
      options_json: {},
    })
    expect(payload.username).toBeUndefined()
    expect(payload.credential).toBeUndefined()
  })
})

it('Modbus 连接参数写错键名时提交前拦下，不等采集侧离线才发现', async () => {
  const wrapper = await render({
    ...source(),
    protocol: 'modbus_tcp',
    endpoint: 'modbus.tcp://10.0.0.9:502',
    username: null,
    has_credential: false,
    read_mode: 'poll',
    options_json: { byte_oder: 'big' },
  })
  await submit(wrapper, '保存')
  expect(wrapper.emitted('update')).toBeUndefined()
  expect(wrapper.text()).toContain('不支持的连接参数 byte_oder')
  expect(wrapper.text()).toContain('max_requests_per_cycle')
})

describe('编辑', () => {
  it('回填安全两键与其余连接参数各归各位，编码只读', async () => {
    const wrapper = await render(source())
    const code = wrapper
      .findAll('input')
      .find((one) => one.attributes('placeholder')?.includes('plant1_plc'))
    expect(code?.attributes('disabled')).toBeDefined()

    await submit(wrapper, '保存')
    const payload = updatedPayload(wrapper)
    // ⚠ 其余连接参数（cert_path）不许被安全两键的写入顶掉
    expect(payload.options_json).toEqual({
      security_mode: 'None',
      security_policy: 'None',
      cert_path: '/etc/certs/plc.pem',
    })
    expect(payload.username).toBe('operator')
    expect(payload.description).toBe('车间主 PLC')
    // 没动口令就不带 credential 字段
    expect('credential' in payload).toBe(false)
  })

  it('⚠ 勾「清空密码」发显式 null——与「不动」必须分得开', async () => {
    const wrapper = await render(source())
    // 「清空密码」是表单里唯一带可见 label 的开关（启用开关走 aria-label）
    const clear = wrapper
      .findAll('[role="switch"]')
      .find((one) => one.attributes('aria-label') === undefined)
    if (clear === undefined) throw new Error('没有「清空密码」开关')
    await clear.trigger('click')
    await submit(wrapper, '保存')

    expect(updatedPayload(wrapper).credential).toBeNull()
  })

  it('填了新口令就带上它', async () => {
    const wrapper = await render(source())
    await fill(wrapper, '留空表示不修改', 'new-secret')
    await submit(wrapper, '保存')

    expect(updatedPayload(wrapper).credential).toBe('new-secret')
  })
})

it('清空轮询周期提交时拦下，不发一个缺字段的请求', async () => {
  const wrapper = await render({ ...source(), read_mode: 'poll' })
  const poll = wrapper
    .findAllComponents(DtNumberInput)
    .find((one) => one.props('modelValue') === 1000)
  if (poll === undefined) throw new Error('没有轮询周期输入框')
  poll.vm.$emit('update:modelValue', undefined)
  await submit(wrapper, '保存')
  expect(wrapper.emitted('update')).toBeUndefined()
  expect(wrapper.text()).toContain('请填写轮询周期')
})

describe('误关保护', () => {
  it('还没动过时点外面照常关得掉', async () => {
    const wrapper = await render(null)

    await wrapper.find('.dt-modal__backdrop').trigger('click')

    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })

  it('⚠ 填过之后点外面不关：这一屏十几个字段，误触一次就全没了', async () => {
    const wrapper = await render(null)

    await fill(wrapper, '1号生产线', '一号车间 PLC')
    await wrapper.find('.dt-modal__backdrop').trigger('click')

    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    expect(wrapper.text()).toContain('存在未提交的更改')
  })
})

it('已有安全配置不可静默降级或继续提交', async () => {
  const wrapper = await render({
    ...source(),
    options_json: { security_mode: 'Sign', security_policy: 'Basic256Sha256' },
  })
  await submit(wrapper, '保存')
  expect(wrapper.emitted('update')).toBeUndefined()
  expect(wrapper.text()).toContain('安全模式和策略须同时为 None')
})

it('加密数据源要求可信指纹，匿名保存并清除原有凭据', async () => {
  const wrapper = await render({
    ...source(),
    options_json: {
      security_mode: 'SignAndEncrypt',
      security_policy: 'Basic256Sha256',
      other_option: 'preserved',
    },
  })
  expect(wrapper.text()).toContain('Anonymous（匿名）')
  expect(wrapper.text()).toContain('保存后将清除')
  expect(wrapper.find('input[type="password"]').exists()).toBe(false)
  await submit(wrapper, '保存')
  expect(wrapper.emitted('update')).toBeUndefined()
  expect(wrapper.text()).toContain('请填写服务端证书的 SHA-256 指纹')

  await fill(
    wrapper,
    '64 位十六进制指纹',
    Array<string>(32).fill('AB').join(':'),
  )
  await submit(wrapper, '保存')
  expect(updatedPayload(wrapper)).toMatchObject({
    username: null,
    credential: null,
    options_json: {
      security_mode: 'SignAndEncrypt',
      security_policy: 'Basic256Sha256',
      server_certificate_sha256: 'ab'.repeat(32),
      other_option: 'preserved',
    },
  })
})

it('缺客户端证书时引导手动创建，保留原有表单并等待服务端证书确认', async () => {
  vi.mocked(collectApi.readOpcuaClientCertificate).mockResolvedValue(null)
  const issue = vi
    .spyOn(collectApi, 'createOpcuaClientCertificate')
    .mockResolvedValue(clientCertificate)
  const endpoint = 'opc.tcp://aveva:48031/'
  const certificate = {
    sha256: 'c'.repeat(64),
    certificate_der: 'Y2VydGlmaWNhdGU=',
    application_uri: 'urn:test:aveva',
  }
  const discover = vi.spyOn(collectApi, 'discoverOpcuaCertificate')
  discover.mockResolvedValue(certificate)
  try {
    const wrapper = await render(null)
    await fill(wrapper, '1号生产线', 'AVEVA')
    await fill(wrapper, 'plant1_plc', 'aveva')
    await fill(wrapper, 'opc.tcp://host:4840', endpoint)
    await vi.waitFor(() => expect(wrapper.text()).toContain(certificate.sha256))
    expect(discover).toHaveBeenCalledWith(endpoint, expect.any(AbortSignal))
    expect(wrapper.text()).toContain('创建客户端证书')
    await submit(wrapper, '确认证书并保存')
    expect(issue).not.toHaveBeenCalled()
    expect(wrapper.emitted('create')).toBeUndefined()
    await submit(wrapper, '创建客户端证书')
    expect(issue).toHaveBeenCalledTimes(1)
    expect(wrapper.text()).toContain('下载 DER 证书')
    expect(wrapper.emitted('create')).toBeUndefined()
    await submit(wrapper, '确认证书并保存')

    expect(createdPayload(wrapper)).toMatchObject({
      name: 'AVEVA',
      code: 'aveva',
      endpoint,
      is_enabled: true,
      options_json: {
        security_mode: 'SignAndEncrypt',
        security_policy: 'Basic256Sha256',
        server_certificate_sha256: certificate.sha256,
        server_certificate_der: certificate.certificate_der,
      },
    })
  } finally {
    discover.mockRestore()
  }
})

it('读取失败时仅允许重读，客户端证书缺失时已有服务端指纹也不可启用', async () => {
  const read = vi.mocked(collectApi.readOpcuaClientCertificate)
  read.mockRejectedValue(new BizError(51101, '采集器离线', 503, 'trace'))
  const wrapper = await render({
    ...source(),
    options_json: {
      security_mode: 'SignAndEncrypt',
      security_policy: 'Basic256Sha256',
      server_certificate_sha256: 'c'.repeat(64),
    },
  })
  expect(read).toHaveBeenCalledTimes(1)
  expect(wrapper.text()).toContain('采集器离线')
  expect(wrapper.text()).not.toContain('创建客户端证书')
  read.mockResolvedValue(null)
  await submit(wrapper, '重试读取')
  expect(wrapper.text()).toContain('创建客户端证书')
  await submit(wrapper, '保存')
  expect(wrapper.emitted('update')).toBeUndefined()
  await wrapper.get('[role="switch"]').trigger('click')
  await submit(wrapper, '保存')
  expect(updatedPayload(wrapper).is_enabled).toBe(false)
})

it.each([true, false])(
  '客户端证书过期时提示对应的换证入口，允许在线更换为 %s',
  async (canReplace) => {
    vi.mocked(collectApi.readOpcuaClientCertificate).mockResolvedValue({
      ...clientCertificate,
      not_valid_after: '2021-01-01T00:00:00Z',
      can_replace: canReplace,
    })
    const wrapper = await render({
      ...source(),
      options_json: {
        security_mode: 'SignAndEncrypt',
        security_policy: 'Basic256Sha256',
        server_certificate_sha256: 'c'.repeat(64),
      },
    })
    expect(wrapper.text()).toContain('客户端证书已过期')
    expect(wrapper.text()).toContain(
      canReplace ? '采集页的「客户端证书」' : '请联系部署管理员',
    )
    expect(wrapper.text()).not.toContain('创建客户端证书')
    await submit(wrapper, '保存')
    expect(wrapper.emitted('update')).toBeUndefined()
  },
)

it('更换端点后清除原有指纹，避免把已确认的证书写入新端点', async () => {
  const wrapper = await render({
    ...source(),
    options_json: {
      security_mode: 'SignAndEncrypt',
      security_policy: 'Basic256Sha256',
      server_certificate_sha256: 'a'.repeat(64),
      server_certificate_der: 'Y2VydGlmaWNhdGU=',
    },
  })
  await fill(wrapper, 'opc.tcp://host:4840', 'opc.tcp://other:4840/')
  await submit(wrapper, '保存')
  expect(wrapper.emitted('update')).toBeUndefined()
  expect(wrapper.text()).toContain('请填写服务端证书的 SHA-256 指纹')
})

it('换端点时取消旧证书请求，晚到的旧指纹不能覆盖预览', async () => {
  const oldCertificate = {
    sha256: 'a'.repeat(64),
    certificate_der: 'b2xk',
    application_uri: 'urn:test:old',
  }
  const newCertificate = {
    sha256: 'b'.repeat(64),
    certificate_der: 'bmV3',
    application_uri: 'urn:test:new',
  }
  let resolveOld: ((value: CollectCertificateDiscovery) => void) | undefined
  const oldRequest = new Promise<CollectCertificateDiscovery>((resolve) => {
    resolveOld = resolve
  })
  const discover = vi
    .spyOn(collectApi, 'discoverOpcuaCertificate')
    .mockReturnValueOnce(oldRequest)
    .mockResolvedValueOnce(newCertificate)
  const wrapper = await render(null)

  await fill(wrapper, 'opc.tcp://host:4840', 'opc.tcp://old:4840/')
  await vi.waitFor(() => expect(discover).toHaveBeenCalledTimes(1))
  const oldSignal = discover.mock.calls[0]?.[1]
  await fill(wrapper, 'opc.tcp://host:4840', 'opc.tcp://new:4840/')
  expect(oldSignal?.aborted).toBe(true)
  await vi.waitFor(() =>
    expect(wrapper.text()).toContain(newCertificate.sha256),
  )

  resolveOld?.(oldCertificate)
  await flushPromises()
  expect(wrapper.text()).not.toContain(oldCertificate.sha256)
  expect(wrapper.text()).toContain(newCertificate.sha256)
})
