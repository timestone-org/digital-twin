/**
 * @fileoverview 验证隐藏字段校验、OptionsEditor 重复键阻断提交，以及 KeepAlive 停用暂停订阅与轮询。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, KeepAlive, nextTick, ref } from 'vue'
import type { LlmProviderKind } from '@dt/contracts'

import * as reportsApi from '@/api/reports'
import { usePointSamples } from '@/composables/usePointSamples'
import { useLatestReport } from '@/features/reports/scripts/useLatestReport'
import OptionsEditor from '@/pages/Collect/components/OptionsEditor.vue'
import SourceFormDialog from '@/pages/Collect/components/SourceFormDialog.vue'
import {
  toCreateInput as toSourceCreateInput,
  validateSourceForm,
  type SourceFormValues,
} from '@/pages/Collect/scripts/sourceFormPayload'
import {
  toCreateInput as toProviderCreateInput,
  validateForm as validateProviderForm,
  type ProviderForm,
} from '@/pages/System/Models/scripts/providerForm'

// 测试用 OpenAI 兼容模型提供方类型
const OPENAI_KIND: LlmProviderKind = {
  code: 'openai_compat',
  label: 'OpenAI 兼容',
  description: 'OpenAI 兼容接口',
  is_endpoint_required: true,
  is_login_required: false,
  model_kinds: ['chat', 'embedding'],
  consumers: [],
  presets: [],
  efforts: [],
  rerank_dialects: [],
}

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

/** 验证隐藏字段校验与重复参数键阻断提交契约。 */
describe('隐藏字段校验与 OptionsEditor 重复键阻断提交', () => {
  /** 验证订阅模式下隐藏的轮询周期不阻断表单提交。 */
  it('OPC UA subscribe 模式下隐藏的无效 pollIntervalMs 不阻断提交且回落合法周期', () => {
    const form: SourceFormValues = {
      protocol: 'opcua',
      name: 'PLC-1',
      code: 'plc_1',
      description: '',
      endpoint: 'opc.tcp://127.0.0.1:4840',
      securityMode: 'None',
      securityPolicy: 'None',
      serverCertificateSha256: '',
      readMode: 'subscribe',
      pollIntervalMs: Number.NaN,
      username: '',
      credential: '',
      isCredentialCleared: false,
      isEnabled: true,
      extraOptions: {},
      hasCredential: false,
    }
    expect(validateSourceForm(form, false)).toBeNull()
    expect(toSourceCreateInput(form).poll_interval_ms).toBe(1000)
  })

  /** 验证无向量模型时隐藏维度字段不阻断提交且不写入选项。 */
  it('ProviderForm 无 embedding 模型时隐藏的 mrlSourceDimensions 不阻断提交且不泄露到 options', () => {
    const form: ProviderForm = {
      kind: 'openai_compat',
      name: '网关',
      baseUrl: 'https://llm.example.com/v1',
      apiKey: 'sk-test',
      isEnabled: true,
      models: [
        {
          key: 'm1',
          name: 'gpt-4o',
          kind: 'chat',
          hasVision: false,
          dimensions: '',
        },
      ],
      extraBody: '',
      defaultEffort: '',
      rerankDialect: '',
      mrlSourceDimensions: 'invalid-dim',
      lang: '',
      formulaEnabled: false,
      tableEnabled: false,
      notes: '',
    }
    expect(validateProviderForm(form, OPENAI_KIND, false)).toBeNull()
    const payload = toProviderCreateInput(form, OPENAI_KIND)
    expect(payload.options).toBeNull()

    const withValidHidden = { ...form, mrlSourceDimensions: '1536' }
    expect(validateProviderForm(withValidHidden, OPENAI_KIND, false)).toBeNull()
    expect(
      toProviderCreateInput(withValidHidden, OPENAI_KIND).options,
    ).toBeNull()
  })

  /** 验证选项编辑器存在重复键时阻断数据源表单提交。 */
  it('OptionsEditor 存在重复参数名时 SourceFormDialog 阻断保存而非静默丢弃修改', async () => {
    const wrapper = mount(SourceFormDialog, {
      props: {
        modelValue: true,
        source: null,
        fixedProtocol: 'opcua',
      },
      attachTo: document.body,
    })
    await flushPromises()

    const editor = wrapper.getComponent(OptionsEditor)
    editor.vm.$emit('update:duplicated', ['timeout_ms'])
    await nextTick()

    const createBtn = [...document.body.querySelectorAll('button')].find(
      (btn) => btn.textContent?.includes('创建'),
    )
    expect(createBtn).toBeDefined()
    createBtn?.click()
    await nextTick()

    expect(wrapper.emitted('create')).toBeUndefined()
    expect(document.body.textContent).toContain('timeout_ms')
    wrapper.unmount()
  })
})

/** 验证 KeepAlive 停用期间暂停订阅与后台轮询。 */
describe('KeepAlive 停用时暂停订阅与后台轮询', () => {
  /** 验证点位采样组合式函数随停用退订、随激活重订。 */
  it('usePointSamples 在 KeepAlive 停用时退订并在重新激活时重订', async () => {
    const unsub = vi.fn()
    const subscribe = vi.fn(() => unsub)

    const LiveChild = defineComponent({
      name: 'LiveChild',
      /** 初始化并订阅实时点位采样。 */
      setup() {
        usePointSamples(
          () => ['s1:p1'],
          () => 'dash-1',
          subscribe,
        )
        return () => h('div', 'live')
      },
    })
    const Other = defineComponent({
      name: 'OtherChild',
      setup: () => () => h('div', 'other'),
    })

    const showLive = ref(true)
    const Host = defineComponent({
      /** 根据状态切换渲染活跃子组件与占位组件。 */
      setup() {
        return () =>
          h(KeepAlive, null, {
            default: () => (showLive.value ? h(LiveChild) : h(Other)),
          })
      },
    })

    const wrapper = mount(Host)
    expect(subscribe).toHaveBeenCalledTimes(1)
    expect(unsub).toHaveBeenCalledTimes(0)

    showLive.value = false
    await nextTick()
    expect(unsub).toHaveBeenCalledTimes(1)

    showLive.value = true
    await nextTick()
    expect(subscribe).toHaveBeenCalledTimes(2)
    wrapper.unmount()
  })

  /** 验证最新报表组合式函数在停用期间不再触发定时轮询。 */
  it('useLatestReport 在 KeepAlive 停用期间停止定时轮询', async () => {
    vi.useFakeTimers()
    const latestSpy = vi
      .spyOn(reportsApi, 'getLatestReportRender')
      .mockResolvedValue({
        template_id: 'tpl-1',
        template_name: '日报',
        template_code: 'daily',
        render: null,
        watermark_text: null,
      })

    const ReportChild = defineComponent({
      name: 'ReportChild',
      /** 初始化并启动最新报表轮询。 */
      setup() {
        useLatestReport(
          () => 'daily',
          () => 10,
          () => true,
        )
        return () => h('div', 'report')
      },
    })
    const Other = defineComponent({
      name: 'OtherChild',
      setup: () => () => h('div', 'other'),
    })

    const showReport = ref(true)
    const Host = defineComponent({
      /** 根据状态切换渲染报表子组件与占位组件。 */
      setup() {
        return () =>
          h(KeepAlive, null, {
            default: () => (showReport.value ? h(ReportChild) : h(Other)),
          })
      },
    })

    const wrapper = mount(Host)
    await flushPromises()
    expect(latestSpy).toHaveBeenCalledTimes(1)

    showReport.value = false
    await nextTick()
    await vi.advanceTimersByTimeAsync(35_000)
    expect(latestSpy).toHaveBeenCalledTimes(1)

    wrapper.unmount()
  })
})
