/**
 * @fileoverview 验证详情面板切换实例重载、实例表单异步预填与导入弹窗提交态禁用行为。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import type { OpcuaInstance } from '@dt/contracts'
import { DtModal } from '@dt/ui'

import * as opcuaApi from '@/api/opcua'
import * as reportsApi from '@/api/reports'
import ImportDialog from '@/pages/Reports/Templates/components/ImportDialog.vue'
import SecurityPanel from '@/pages/Tools/OpcuaServerDetail/components/SecurityPanel.vue'
import SessionsPanel from '@/pages/Tools/OpcuaServerDetail/components/SessionsPanel.vue'
import InstanceFormDialog from '@/pages/Tools/OpcuaServers/components/InstanceFormDialog.vue'

/**
 * 构造用于测试的 OPC UA 实例对象。
 * @param id 实例唯一标识
 */
function makeInstance(id: string): OpcuaInstance {
  return {
    id,
    name: `实例 ${id}`,
    description: '',
    port: 48400,
    endpoint_path: '/digitaltwin',
    endpoint_url: 'opc.tcp://127.0.0.1:48400/digitaltwin',
    namespace_uri: 'urn:dt:test',
    security_policies: ['Basic256Sha256_SignAndEncrypt'],
    is_anonymous_allowed: false,
    is_autostart: false,
    desired_state: 'running',
    is_running: true,
    has_pending_restart: false,
    pending_fields: [],
    certificate: {
      fingerprint: null,
      subject: null,
      expires_at: null,
    },
    node_count: 0,
    session_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
}

beforeEach(() => {
  setActivePinia(createPinia())
  sessionStorage.clear()
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证 OPC UA 详情面板切换实例时自动重新加载数据。 */
describe('OPC UA 详情面板切换 instance.id 自动重载', () => {
  /** 验证安全面板切换实例时重新获取凭据与证书。 */
  it('SecurityPanel 切换实例时重新拉取目标实例凭据与证书', async () => {
    const listCreds = vi
      .spyOn(opcuaApi, 'listCredentials')
      .mockResolvedValue([])
    const listCerts = vi
      .spyOn(opcuaApi, 'listTrustedCertificates')
      .mockResolvedValue([])

    const wrapper = mount(SecurityPanel, {
      props: { instance: makeInstance('inst-a') },
    })
    await flushPromises()
    expect(listCreds).toHaveBeenCalledWith('inst-a')
    expect(listCerts).toHaveBeenCalledWith('inst-a')

    await wrapper.setProps({ instance: makeInstance('inst-b') })
    await flushPromises()
    expect(listCreds).toHaveBeenLastCalledWith('inst-b')
    expect(listCerts).toHaveBeenLastCalledWith('inst-b')
    wrapper.unmount()
  })

  /** 验证会话面板切换实例时重新获取新实例会话。 */
  it('SessionsPanel 切换实例时立刻清空旧会话并拉取新实例会话', async () => {
    const listSessions = vi
      .spyOn(opcuaApi, 'listSessions')
      .mockResolvedValue([])

    const wrapper = mount(SessionsPanel, {
      props: { instance: makeInstance('inst-a') },
    })
    await flushPromises()
    expect(listSessions).toHaveBeenCalledWith('inst-a')

    await wrapper.setProps({ instance: makeInstance('inst-b') })
    await flushPromises()
    expect(listSessions).toHaveBeenLastCalledWith('inst-b')
    wrapper.unmount()
  })
})

/** 验证实例表单异步预填端口池时保持未修改状态。 */
describe('InstanceFormDialog 异步端口池预填保持未修改干净状态', () => {
  /** 验证端口池异步返回后未编辑的新建表单仍处于干净状态。 */
  it('新建实例打开后端口池异步返回不会把未改动表单标脏', async () => {
    vi.spyOn(opcuaApi, 'getPortPool').mockResolvedValue({
      total: 11,
      used: 0,
      available: 11,
      instance_count: 0,
      max_instances: 11,
      free_ports: [48400, 48401],
    })

    const wrapper = mount(InstanceFormDialog, {
      props: { modelValue: true, instance: null },
      attachTo: document.body,
    })
    await flushPromises()

    const modal = wrapper.getComponent(DtModal)
    expect(modal.props('dirty')).toBe(false)
    wrapper.unmount()
  })
})

/** 验证导入弹窗提交创建请求期间禁用放弃操作。 */
describe('ImportDialog 创建模板在途禁用放弃按钮', () => {
  /** 验证创建模板请求未结束时放弃导入按钮不可点击。 */
  it('createReport 请求在途时放弃此次导入按钮处于禁用态', async () => {
    const captured: { release: (() => void) | null } = { release: null }
    vi.spyOn(reportsApi, 'importReport').mockResolvedValue({
      id: 'job-1',
    } as never)
    vi.spyOn(reportsApi, 'getReportRender').mockResolvedValue({
      id: 'job-1',
      status: 'succeeded',
      imported: {
        doc_json: { type: 'doc', content: [] },
        page_json: {},
        dropped: [],
      },
    } as never)
    const createReport = vi
      .spyOn(reportsApi, 'createReport')
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            captured.release = () =>
              resolve({
                id: 'tpl-1',
                name: '能耗日报',
                code: 'energy',
              } as never)
          }),
      )

    const wrapper = mount(ImportDialog, {
      props: { modelValue: true },
      attachTo: document.body,
    })
    const input =
      document.body.querySelector<HTMLInputElement>('input[type="file"]')
    expect(input).not.toBeNull()
    const file = new File(['docx'], 'report.docx', {
      type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    input?.dispatchEvent(new Event('change'))
    await flushPromises()

    const textInputs = [
      ...document.body.querySelectorAll<HTMLInputElement>(
        'input:not([type="file"])',
      ),
    ]
    const codeInput = textInputs[1]
    expect(codeInput).toBeDefined()
    if (codeInput !== undefined) {
      codeInput.value = 'energy_daily'
      codeInput.dispatchEvent(new Event('input'))
    }
    await flushPromises()

    const createBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('创建模板'),
    )
    expect(createBtn).toBeDefined()
    createBtn?.click()
    await flushPromises()
    expect(createReport).toHaveBeenCalledTimes(1)

    const discardBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('放弃此次导入'),
    )
    expect(discardBtn).toBeDefined()
    expect(discardBtn?.disabled).toBe(true)

    captured.release?.()
    await flushPromises()
    wrapper.unmount()
  })
})
