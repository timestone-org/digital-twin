/**
 * @fileoverview 验证常规业务页与弹窗中危修复：详情面板切换实体重载、
 * InstanceFormDialog 异步端口池预填不误标脏、ImportDialog 创建在途禁用放弃按钮。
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

describe('OPC UA 详情面板切换 instance.id 自动重载', () => {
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

describe('InstanceFormDialog 异步端口池预填保持未修改干净状态', () => {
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

describe('ImportDialog 创建模板在途禁用放弃按钮', () => {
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
