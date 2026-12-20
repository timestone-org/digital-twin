// @vitest-environment happy-dom
/** @fileoverview 第三方 HTTP 连接在线管理弹窗：列表加载、新建/编辑/校验与删除。 */
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DtButton, DtInput, DtModal, DtSelect } from '@dt/ui'
import type * as DtUi from '@dt/ui'
import type { ReportApiConnectionItem } from '@dt/contracts'
import * as api from '@/api/reports'
import ApiConnectionDialog from '@/pages/Reports/Editor/components/ApiConnectionDialog.vue'

const askMock = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)

vi.mock('@dt/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof DtUi>()
  return {
    ...actual,
    useConfirm: () => ({ ask: askMock }),
    useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }),
  }
})

// 数据库管理的测试 HTTP 连接项
const DB_ITEM: ReportApiConnectionItem = {
  id: 'conn-1',
  code: 'mes_erp',
  name: '工厂 MES',
  description: '产线能耗',
  base_url: 'https://mes.example.com',
  auth_type: 'bearer',
  auth_header_name: null,
  username: null,
  has_credential: true,
  headers: { 'X-Tenant': 'p1' },
  is_enabled: true,
  origin: 'database',
  row_version: 2,
  created_at: '2026-11-01T00:00:00Z',
  updated_at: '2026-11-02T00:00:00Z',
}

// 平台自动接入的测试 HTTP 连接项
const ENV_ITEM: ReportApiConnectionItem = {
  id: null,
  code: 'bdm',
  name: '能管系统',
  description: null,
  base_url: null,
  auth_type: 'api_key',
  auth_header_name: 'X-API-Key',
  username: null,
  has_credential: true,
  headers: {},
  is_enabled: true,
  origin: 'bdm',
  row_version: 0,
  created_at: null,
  updated_at: null,
}

afterEach(() => {
  vi.restoreAllMocks()
  askMock.mockResolvedValue(true)
})

/** 挂载 HTTP 连接管理弹窗组件。 */
function mountDialog() {
  return mount(ApiConnectionDialog, {
    props: { modelValue: false },
    global: { stubs: { teleport: true } },
  })
}

/** 验证 HTTP 连接管理弹窗的列表加载、新建、编辑与删除行为。 */
describe('ApiConnectionDialog', () => {
  /** 验证打开弹窗加载列表并完成新建表单校验与提交。 */
  it('打开弹窗加载连接列表，支持新建、校验与提交', async () => {
    vi.spyOn(api, 'listReportApiConnections').mockResolvedValue([
      DB_ITEM,
      ENV_ITEM,
    ])
    const createSpy = vi
      .spyOn(api, 'createReportApiConnection')
      .mockResolvedValue(DB_ITEM)
    const wrapper = mountDialog()
    await wrapper.setProps({ modelValue: true })
    await flushPromises()
    expect(wrapper.text()).toContain('工厂 MES')
    expect(wrapper.text()).toContain('平台自动接入')

    const createBtn = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text().includes('新建 HTTP 连接'))
    await createBtn?.trigger('click')
    await flushPromises()

    const saveBtn = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text().includes('创建连接'))
    expect(saveBtn).toBeDefined()
    await saveBtn?.trigger('click')
    expect(wrapper.text()).toContain('连接编码')

    /**
     * 按标签关键字查找输入框并更新其值。
     * @param labelPart 输入框标签关键字。
     * @param val 要写入的值。
     */
    const setInput = (labelPart: string, val: string) => {
      const found = wrapper.findAllComponents(DtInput).find((i) => {
        const label: unknown = i.props('label')
        return typeof label === 'string' && label.includes(labelPart)
      })
      expect(found, `missing input ${labelPart}`).toBeDefined()
      found?.vm.$emit('update:modelValue', val)
    }
    setInput('连接编码', 'erp_api')
    setInput('连接名称', 'ERP 接口')
    setInput('基础 URL', 'https://erp.example.com')
    const authSelect = wrapper.findComponent(DtSelect)
    authSelect.vm.$emit('update:modelValue', 'api_key')
    await flushPromises()
    setInput('API Key 值', 'secret-k')
    await flushPromises()
    const submitBtn = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text().includes('创建连接'))
    await submitBtn?.trigger('click')
    await flushPromises()
    expect(createSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        code: 'erp_api',
        auth_type: 'api_key',
        credential: 'secret-k',
      }),
    )
    expect(wrapper.emitted('changed')).toBeTruthy()
    wrapper.unmount()
  })

  /** 验证支持编辑在线连接与确认删除。 */
  it('支持编辑在线连接与确认删除', async () => {
    vi.spyOn(api, 'listReportApiConnections').mockResolvedValue([DB_ITEM])
    const updateSpy = vi
      .spyOn(api, 'updateReportApiConnection')
      .mockResolvedValue(DB_ITEM)
    const deleteSpy = vi
      .spyOn(api, 'deleteReportApiConnection')
      .mockResolvedValue(undefined)
    const wrapper = mountDialog()
    await wrapper.setProps({ modelValue: true })
    await flushPromises()

    const editBtn = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text().includes('编辑'))
    await editBtn?.trigger('click')
    await flushPromises()
    const saveBtn = wrapper
      .findAllComponents(DtButton)
      .find((btn) => btn.text().includes('保存'))
    await saveBtn?.trigger('click')
    await flushPromises()
    expect(updateSpy).toHaveBeenCalledWith(
      'conn-1',
      expect.objectContaining({ expected_version: 2, name: '工厂 MES' }),
    )

    const delBtn = wrapper.find('button[aria-label*="删除"]')
    await delBtn.trigger('click')
    await flushPromises()
    expect(deleteSpy).toHaveBeenCalledWith('conn-1')

    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])
    wrapper.unmount()
  })
})
