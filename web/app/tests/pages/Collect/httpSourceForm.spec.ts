/** @fileoverview HTTP 数据源表单的真实 DOM、认证凭据与请求配置契约。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { CollectSource } from '@dt/contracts'
import SourceFormDialog from '@/pages/Collect/components/SourceFormDialog.vue'

enableAutoUnmount(afterEach)
beforeEach(() => {
  document.body.innerHTML = ''
})

/**
 * 挂载 HTTP 数据源表单弹窗。
 * @param source 待编辑的数据源，空表示新建
 */
async function render(
  source: CollectSource | null = null,
): Promise<VueWrapper> {
  const wrapper = mount(SourceFormDialog, {
    props: { modelValue: true, source, fixedProtocol: 'http' },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}
/**
 * 展开指定下拉控件并选择目标选项。
 * @param wrapper 组件挂载包装器
 * @param selector 触发器选择器
 * @param label 目标选项显示文案
 */
async function choose(
  wrapper: VueWrapper,
  selector: string,
  label: string,
): Promise<void> {
  await wrapper.find(selector).trigger('click')
  await flushPromises()
  const option = [
    ...document.body.querySelectorAll<HTMLElement>('[role="option"]'),
  ].find((node) => node.textContent?.trim() === label)
  if (option === undefined) throw new Error(`没有选项 ${label}`)
  option.click()
  await flushPromises()
}
/**
 * 点击表单内指定文案的按钮并等待异步更新。
 * @param wrapper 组件挂载包装器
 * @param label 按钮显示文案
 */
async function press(wrapper: VueWrapper, label: string): Promise<void> {
  const button = wrapper.findAll('button').find((node) => node.text() === label)
  if (button === undefined) throw new Error(`没有按钮 ${label}`)
  await button.trigger('click')
  await flushPromises()
}
/** 打开新建 HTTP 数据源表单并填入必填基本信息。 */
async function httpForm(): Promise<VueWrapper> {
  const wrapper = await render()
  await wrapper
    .find('input[placeholder="如：能源平台接口"]')
    .setValue('HTTP 能源接口')
  await wrapper
    .find('input[placeholder="如：plant1_plc"]')
    .setValue('energy_http')
  await wrapper
    .find('input[placeholder="https://api.example.com/metrics"]')
    .setValue('https://api.example.com/metrics')
  return wrapper
}
/** 构造已配置认证的 HTTP 数据源夹具。 */
function httpSource(): CollectSource {
  return {
    id: 's1',
    name: 'HTTP 能源接口',
    code: 'energy_http',
    description: null,
    protocol: 'http',
    endpoint: 'https://api.example.com/metrics',
    username: null,
    has_credential: true,
    options_json: { auth_type: 'bearer' },
    read_mode: 'poll',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 1,
    live_point_limit: 1000,
    runtime: {
      state: 'online',
      point_count: 1,
      error_category: null,
      error_detail: null,
      leader_instance: null,
      updated_at: null,
    },
    created_at: '2026-10-05T00:00:00Z',
    updated_at: '2026-10-05T00:00:00Z',
  }
}

/** HTTP 数据源请求参数表单测试。 */
describe('HTTP 请求配置', () => {
  /** 验证创建请求采用用户输入的轮询间隔。 */
  it('轮询间隔输入提交新值，创建请求采用控件中的周期', async () => {
    const wrapper = await httpForm()
    const label = wrapper
      .findAll('label')
      .find((one) => one.text() === '轮询间隔（毫秒）')
    const interval = wrapper.get(`[id="${label?.attributes('for') ?? ''}"]`)
    await interval.setValue('1500')
    await interval.trigger('change')
    await press(wrapper, '创建')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      poll_interval_ms: 1500,
    })
  })

  /** 验证提交期间禁用关闭并在完成后恢复取消操作。 */
  it('提交中不关闭表单，解除加载后取消按钮可关闭', async () => {
    const wrapper = await httpForm()
    await wrapper.setProps({ loading: true })
    expect(
      wrapper
        .findAll('button')
        .find((one) => one.text() === '取消')
        ?.attributes('disabled'),
    ).toBeDefined()
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
    await wrapper.setProps({ loading: false })
    await press(wrapper, '取消')
    expect(wrapper.emitted('update:modelValue')?.[0]).toEqual([false])
  })
  /** 验证表单可见标签均正确关联到对应输入控件。 */
  it.each(['采集模式', '轮询间隔（毫秒）'])(
    '%s 的可见标签关联真实控件',
    async (label) => {
      const wrapper = await httpForm()
      const visible = wrapper
        .findAll('label')
        .find((node) => node.text().replace('*', '').trim() === label)
      expect(visible, label).toBeDefined()
      const controlId = visible?.attributes('for')
      const control = wrapper.find(`[id="${controlId ?? ''}"]`)
      expect(control.exists(), label).toBe(true)
      expect(control.attributes('role')).toBe(
        label === '轮询间隔（毫秒）' ? 'spinbutton' : 'combobox',
      )
    },
  )
  /** 验证 HTTP 协议只读展示并提交默认 GET 轮询配置。 */
  it('协议由页面定死并只读展示，固定轮询并提交 GET 默认配置', async () => {
    const wrapper = await httpForm()
    expect(wrapper.text()).toContain('协议：HTTP / HTTPS')
    expect(wrapper.text()).toContain('认证方式')
    expect(wrapper.text()).toContain('轮询')
    expect(
      wrapper.find('textarea[aria-label="HTTP 请求头 JSON"]').exists(),
    ).toBe(true)
    await press(wrapper, '创建')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      protocol: 'http',
      read_mode: 'poll',
      endpoint: 'https://api.example.com/metrics',
      options_json: {
        auth_type: 'none',
        method: 'GET',
        timeout_s: '5',
        max_response_bytes: '1048576',
      },
    })
  })
  /** 验证 POST 方法下的请求头、查询参数与请求体正确提交。 */
  it('POST 请求体、字符串查询与请求头随配置提交', async () => {
    const wrapper = await httpForm()
    await choose(wrapper, '[aria-label="HTTP 请求方法"]', 'POST（查询接口）')
    await wrapper
      .find('textarea[aria-label="HTTP 请求头 JSON"]')
      .setValue('{"Accept":"application/json"}')
    await wrapper
      .find('textarea[aria-label="HTTP 查询参数 JSON"]')
      .setValue('{"device":"line1"}')
    await wrapper
      .find('textarea[aria-label="HTTP 请求体 JSON"]')
      .setValue('{"filter":{"site":"plant1"}}')
    await press(wrapper, '创建')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      options_json: {
        method: 'POST',
        body_json: '{"filter":{"site":"plant1"}}',
        query_json: '{"device":"line1"}',
      },
    })
  })
  /** 验证非法 JSON 和夹带认证信息的请求头被拒绝提交。 */
  it('非法 JSON 与普通请求头里的认证信息明确拒绝', async () => {
    const wrapper = await httpForm()
    const headers = wrapper.find('textarea[aria-label="HTTP 请求头 JSON"]')
    await headers.setValue('{')
    await press(wrapper, '创建')
    expect(wrapper.text()).toContain('请求头不是有效 JSON')
    await wrapper
      .find('textarea[aria-label="HTTP 请求头 JSON"]')
      .setValue('{"Authorization":"Bearer secret"}')
    await press(wrapper, '创建')
    expect(wrapper.text()).toContain('请使用认证配置')
    expect(wrapper.emitted('create')).toBeUndefined()
  })
})

/** HTTP 数据源认证方式与凭据安全测试。 */
describe('HTTP 认证', () => {
  /** 验证各类认证方式使用独立密码输入且不泄露凭据到扩展配置。 */
  it.each([
    ['Basic 用户名 / 密码', 'basic', true],
    ['Digest 用户名 / 密码', 'digest', true],
    ['Bearer Token', 'bearer', false],
    ['API Key（请求头）', 'api_key', false],
    ['OAuth 2.0 Client Credentials', 'oauth2_client_credentials', true],
  ])(
    '%s 使用独立密码框，秘密不出现在 options_json 中',
    async (label, authType, hasUsername) => {
      const wrapper = await httpForm()
      await choose(wrapper, '[aria-label="HTTP 认证方式"]', label)
      if (hasUsername)
        await wrapper
          .find(
            `input[placeholder="${authType === 'oauth2_client_credentials' ? 'OAuth Client ID' : 'HTTP 认证用户名'}"]`,
          )
          .setValue('client')
      if (authType === 'oauth2_client_credentials')
        await wrapper
          .find('input[placeholder="https://api.example.com/oauth/token"]')
          .setValue('https://api.example.com/oauth/token')
      const password = wrapper.find('input[type="password"]')
      expect(password.exists()).toBe(true)
      await password.setValue('secret-value')
      await press(wrapper, '创建')
      expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
        credential: 'secret-value',
        options_json: { auth_type: authType },
      })
      const payload: unknown = wrapper.emitted('create')?.[0]?.[0]
      if (typeof payload !== 'object' || payload === null)
        throw new Error('没有创建请求')
      expect(
        JSON.stringify(Reflect.get(payload, 'options_json')),
      ).not.toContain('secret-value')
    },
  )
  /** 验证选择认证方式后未填写凭据时禁止提交。 */
  it('认证未填写凭据时不提交', async () => {
    const wrapper = await httpForm()
    await choose(wrapper, '[aria-label="HTTP 认证方式"]', 'Bearer Token')
    await press(wrapper, '创建')
    expect(wrapper.text()).toContain('请填写认证凭据')
    expect(wrapper.emitted('create')).toBeUndefined()
  })
  /** 验证编辑留空保留凭据以及切回匿名时清空旧账号和凭据。 */
  it('编辑留空保留凭据；切换匿名清空账号及旧凭据', async () => {
    const wrapper = await render(httpSource())
    expect(wrapper.find('input[type="password"]').element).toHaveProperty(
      'value',
      '',
    )
    await press(wrapper, '保存')
    expect(wrapper.emitted('update')?.[0]?.[0]).not.toHaveProperty('credential')
    await choose(wrapper, '[aria-label="HTTP 认证方式"]', '无认证')
    await press(wrapper, '保存')
    expect(wrapper.emitted('update')?.[1]?.[0]).toMatchObject({
      credential: null,
      username: null,
    })
  })
  /** 验证可自定义 API Key 请求头、超时时间与响应大小限制。 */
  it('API Key 可命名专用头，超时与响应限制可编辑', async () => {
    const wrapper = await httpForm()
    await choose(wrapper, '[aria-label="HTTP 认证方式"]', 'API Key（请求头）')
    await wrapper.find('input[placeholder="X-API-Key"]').setValue('X-Plant-Key')
    await wrapper.find('input[type="password"]').setValue('secret')
    const timeout = wrapper.find('input[aria-label="HTTP 请求超时（秒）"]')
    await timeout.setValue('7')
    await timeout.trigger('change')
    const limit = wrapper.find('input[aria-label="HTTP 响应上限（字节）"]')
    await limit.setValue('2048')
    await limit.trigger('change')
    await press(wrapper, '创建')
    expect(wrapper.emitted('create')?.[0]?.[0]).toMatchObject({
      options_json: {
        auth_header: 'X-Plant-Key',
        timeout_s: '7',
        max_response_bytes: '2048',
      },
    })
  })
  /** 验证清空超时输入后回退默认配置且不包含未定义字段。 */
  it('清空超时输入框按默认值走，不把 undefined 当字符串存进去', async () => {
    const wrapper = await httpForm()
    const timeout = wrapper.find('input[aria-label="HTTP 请求超时（秒）"]')
    await timeout.setValue('')
    await timeout.trigger('change')
    await press(wrapper, '创建')
    const created = wrapper.emitted('create')?.[0]?.[0]
    expect(created).toBeDefined()
    expect(JSON.stringify(created)).not.toContain('undefined')
    expect(created).toMatchObject({ options_json: { method: 'GET' } })
  })
  /** 验证 OAuth scope 正确提交且不提供无效的清空凭据开关。 */
  it('OAuth scope 生效；HTTP 不再给一个只会卡住保存的「清空凭据」开关', async () => {
    const wrapper = await render({
      ...httpSource(),
      username: 'client',
      options_json: {
        auth_type: 'oauth2_client_credentials',
        token_endpoint: 'https://api.example.com/oauth/token',
      },
    })
    await wrapper
      .find('input[placeholder="如：read:metrics"]')
      .setValue('read:metrics')
    await press(wrapper, '保存')
    expect(wrapper.emitted('update')?.[0]?.[0]).toMatchObject({
      options_json: { scope: 'read:metrics' },
    })
    expect(wrapper.text()).not.toContain('删掉已保存')
    expect(
      wrapper.find('input[type="password"]').attributes('disabled'),
    ).toBeUndefined()
  })
  /** 验证由 POST 切换回 GET 时移除遗留请求体配置。 */
  it('POST 改 GET 时移除旧请求体', async () => {
    const wrapper = await httpForm()
    await choose(wrapper, '[aria-label="HTTP 请求方法"]', 'POST（查询接口）')
    await wrapper
      .find('textarea[aria-label="HTTP 请求体 JSON"]')
      .setValue('{"value":1}')
    await choose(wrapper, '[aria-label="HTTP 请求方法"]', 'GET')
    await press(wrapper, '创建')
    const payload: unknown = wrapper.emitted('create')?.[0]?.[0]
    if (typeof payload !== 'object' || payload === null)
      throw new Error('没有创建请求')
    expect(Reflect.get(payload, 'options_json')).not.toHaveProperty('body_json')
  })
})
