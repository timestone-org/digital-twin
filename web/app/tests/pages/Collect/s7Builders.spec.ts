/** @fileoverview 西门子 S7 独立配置组件（参数预设、DB 地址构造器、批量建点入口与弹窗）单测。 */
import { createPinia, setActivePinia } from 'pinia'
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { DtNumberInput, DtSelect } from '@dt/ui'

import * as collectApi from '@/api/collect'
import { useAuthStore } from '@/stores/auth'
import S7AddressBuilder from '@/pages/Collect/components/S7AddressBuilder.vue'
import S7DbBatchButton from '@/pages/Collect/components/S7DbBatchButton.vue'
import S7DbBatchDialog from '@/pages/Collect/components/S7DbBatchDialog.vue'
import S7SourceFields from '@/pages/Collect/components/S7SourceFields.vue'
import { defaultS7Options } from '@/pages/Collect/scripts/s7Options'

enableAutoUnmount(afterEach)

beforeAll(async () => {
  await import('pinyin-pro')
})

beforeEach(() => {
  document.body.innerHTML = ''
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** S7 数据源参数预设面板交互契约。 */
describe('S7SourceFields 参数预设面板', () => {
  /** 验证切换 PLC 型号时联动更新连接参数并支持编辑数值项。 */
  it('切换 PLC 型号时联动更新握手模式与默认参数，并允许编辑数值字段', async () => {
    const model = defaultS7Options('s7_1200')
    const wrapper = mount(S7SourceFields, {
      props: {
        modelValue: model,
        'onUpdate:modelValue': (next: Record<string, string>) => {
          void wrapper.setProps({ modelValue: next })
        },
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('优化的块访问')

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 's7_200_smart')
    await flushPromises()
    expect(wrapper.props('modelValue')).toMatchObject({
      plc_model: 's7_200_smart',
      connection_mode: 'tsap',
      local_tsap: '0100',
      remote_tsap: '0200',
    })
    expect(wrapper.find('input[aria-label="本地 TSAP"]').exists()).toBe(true)

    await wrapper.get('input[aria-label="远端 TSAP"]').setValue('0201')
    await flushPromises()
    expect(wrapper.props('modelValue').remote_tsap).toBe('0201')

    const nums = wrapper.findAllComponents(DtNumberInput)
    nums[0]?.vm.$emit('update:modelValue', 480)
    await flushPromises()
    expect(wrapper.props('modelValue').max_pdu_bytes).toBe('480')
  })
})

/** S7 寻址构造器组件联动与记法转换契约。 */
describe('S7AddressBuilder 地址构造器', () => {
  /** 验证经典记法转换为规范地址以及存储区与类型联动。 */
  it('支持经典记法转换以及存储区/类型/偏移联动', async () => {
    const wrapper = mount(S7AddressBuilder, {
      props: {
        modelValue: 'DB10:0:float32',
        'onUpdate:modelValue': (next: string) => {
          void wrapper.setProps({ modelValue: next })
        },
      },
      attachTo: document.body,
    })
    await flushPromises()
    expect(wrapper.text()).toContain('DB10.DBD0')

    await wrapper
      .get('input[placeholder*="DB10:0:float32"]')
      .setValue('DB10.DBD8')
    await flushPromises()
    const convertBtn = wrapper
      .findAll('button')
      .find((one) => one.text() === '转为规范地址')
    expect(convertBtn).toBeDefined()
    await convertBtn?.trigger('click')
    await flushPromises()
    expect(wrapper.props('modelValue')).toBe('DB10:8:float32')
    expect(wrapper.text()).toContain('Byte 8..11')

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'v')
    await flushPromises()
    expect(wrapper.props('modelValue')).toBe('V:8:float32')

    selects[1]?.vm.$emit('update:modelValue', 'bool')
    await flushPromises()
    expect(wrapper.props('modelValue')).toBe('V:8.0:bool')
    expect(wrapper.text()).toContain('Bit 0')
  })
})

/** S7 批量建点入口权限控制与弹窗提交契约。 */
describe('S7DbBatchButton 与 S7DbBatchDialog', () => {
  /** 验证具备管理权限时渲染批量入口并派发打开事件。 */
  it('仅在具备 collect:manage 权限时渲染批量入口并透出 open 事件', async () => {
    const auth = useAuthStore()
    auth.user = {
      id: 'u1',
      username: 'op',
      email: 'op@example.com',
      full_name: null,
      avatar_url: null,
      phone: null,
      is_active: true,
      last_login_at: null,
      created_at: '2026-12-18T00:00:00Z',
      updated_at: '2026-12-18T00:00:00Z',
      role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
      role_permissions: ['collect:manage'],
      direct_permissions: [],
      permissions: ['collect:manage'],
    }
    const wrapper = mount(S7DbBatchButton)
    await wrapper.get('button').trigger('click')
    expect(wrapper.emitted('open')).toHaveLength(1)
  })

  /** 验证 DB 源码解析与连续阵列生成预览及批次提交。 */
  it('解析 TIA DB 源码与连续偏移阵列并提交点位批次', async () => {
    vi.spyOn(collectApi, 'listPoints').mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      size: 200,
    })
    const createPoints = vi
      .spyOn(collectApi, 'createPoints')
      .mockImplementation((input) =>
        Promise.resolve({
          items: input.items.map((item, idx) => ({
            id: `p-${idx}`,
            source_id: input.source_id,
            node_key: `${input.source_id}:${item.code}`,
            code: item.code,
            name: item.name,
            description: item.description ?? null,
            address: item.address,
            data_type: item.data_type ?? 'float',
            unit: null,
            sampling_interval_ms: item.sampling_interval_ms ?? 1000,
            deadband: item.deadband ?? 0,
            archive_enabled: item.archive_enabled ?? true,
            archive_max_interval_ms: 60_000,
            archive_retention_days: item.archive_retention_days ?? null,
            created_at: '2026-12-18T00:00:00Z',
            updated_at: '2026-12-18T00:00:00Z',
          })),
          address_checks: [],
        }),
      )

    const wrapper = mount(S7DbBatchDialog, {
      props: { modelValue: true, sourceId: 'src-s7-1' },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    await wrapper
      .findAll('button')
      .find((one) => one.text() === '填入 DB 源码示例')
      ?.trigger('click')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '解析并预览')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('DB10:0:float32')
    expect(wrapper.text()).toContain('DB10.DBD0')

    await wrapper
      .findAll('button')
      .find((one) => one.text().includes('创建 7 个点位'))
      ?.trigger('click')
    await flushPromises()
    expect(createPoints).toHaveBeenCalledTimes(1)
    expect(wrapper.emitted('imported')).toHaveLength(1)

    await wrapper
      .findAll('button')
      .find((one) => one.text() === '连续偏移阵列生成')
      ?.trigger('click')
    await flushPromises()
    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'v')
    selects[1]?.vm.$emit('update:modelValue', 'int16')
    await flushPromises()
    await wrapper
      .findAll('button')
      .find((one) => one.text() === '生成点位预览')
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('VW0')
    expect(wrapper.text()).toContain('V:14:int16')

    const firstRowName = wrapper.findAll('tbody input')[1]
    await firstRowName?.setValue('模拟转速 1')
    const firstCheckbox = wrapper.find('tbody input[type="checkbox"]')
    await firstCheckbox.setValue(false)
    await flushPromises()
    expect(wrapper.text()).toContain('创建 7 个点位')
  })
})
