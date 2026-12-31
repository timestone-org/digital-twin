/** @fileoverview 运行参数编辑弹窗的渲染展示、危险确认、生效档位提示、权限控制与恢复默认测试。 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import type { RuntimeParamItem } from '@dt/contracts'

import * as runtimeApi from '@/api/runtimeParams'
import RuntimeParamsDialog from '@/pages/System/RuntimeParams/components/RuntimeParamsDialog.vue'
import { useAuthStore } from '@/stores/auth'

const toastError = vi.fn()
const toastSuccess = vi.fn()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useConfirm: () => ({ ask: vi.fn().mockResolvedValue(true) }),
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
      warning: vi.fn(),
    }),
  }
})

/**
 * 构造运行参数测试项。
 *
 * @param over 需要覆盖的参数字段。
 */
function item(over: Partial<RuntimeParamItem> = {}): RuntimeParamItem {
  return {
    section: 'archive',
    key: 'enabled',
    envName: 'COLLECT_ARCHIVE_ENABLED',
    writeCode: 'collect:manage',
    label: '归档总开关',
    hint: '关掉之后完全没有报错。',
    kind: 'switch',
    unit: '',
    step: 1,
    minimum: 0,
    maximum: 1,
    tier: 'instant',
    danger: 'off',
    value: true,
    defaultValue: true,
    overridden: false,
    updatedBy: null,
    updatedAt: null,
    previousValue: null,
    ...over,
  }
}

/**
 * 设置当前登录账号的权限码集合。
 *
 * @param permissions 账号持有的权限码列表。
 */
function signIn(permissions: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    username: 'admin',
    role: { name: 'admin' },
    role_permissions: permissions,
    direct_permissions: [],
    permissions,
  } as never
  auth.accessToken = 'token'
}

/**
 * 模拟参数列表并挂载运行参数编辑弹窗。
 *
 * @param rows 模拟返回的参数项列表。
 */
async function render(rows: RuntimeParamItem[]): Promise<VueWrapper> {
  vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue(rows)
  const wrapper = mount(RuntimeParamsDialog, {
    props: {
      modelValue: true,
      section: 'archive',
      title: '运行参数 · 点位历史归档',
      intro: '总开关在这里拨。',
    },
    attachTo: document.body,
    global: { stubs: { Teleport: true } },
  })
  await flushPromises()
  return wrapper
}

/**
 * 按参数键查找对应的开关控件包装器。
 *
 * @param wrapper 弹窗挂载包装器。
 * @param key 参数键名。
 */
function fieldSwitch(wrapper: VueWrapper, key: string) {
  const found = wrapper.find(`[data-test="field-${key}"]`)
  if (!found.exists()) throw new Error(`没有 field-${key}`)
  return found
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  toastError.mockReset()
  toastSuccess.mockReset()
  document.body.innerHTML = ''
  signIn(['collect:view', 'collect:manage'])
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 运行参数弹窗读取与渲染测试。 */
describe('读与渲染', () => {
  /** 验证打开弹窗即拉取当前分组并展示档位徽标与环境变量名。 */
  it('打开就取当前分组，逐项带档位徽标与环境变量名', async () => {
    const wrapper = await render([
      item(),
      item({
        key: 'batch_rows',
        label: '单批行数',
        kind: 'int',
        unit: '行',
        minimum: 1,
        maximum: 5000,
        tier: 'instant',
        danger: null,
        value: 1000,
        defaultValue: 1000,
      }),
    ])
    expect(vi.mocked(runtimeApi.listRuntimeParams)).toHaveBeenCalledWith(
      'archive',
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).toContain('归档总开关')
    expect(wrapper.text()).toContain('COLLECT_ARCHIVE_ENABLED')
    expect(wrapper.text()).toContain('即时生效')
  })

  /** 验证缺少修改人名称的历史覆盖项显示未知修改者而非账号标识。 */
  it('历史项显示普通缺省与旧值，不显示账号 ID', async () => {
    const actorId = '0196c034-7042-7123-b10a-1b96ed0ff612'
    const wrapper = await render([
      item({ overridden: true, updatedBy: actorId, previousValue: true }),
    ])
    expect(wrapper.text()).toContain('修改者未知')
    expect(wrapper.text()).not.toContain(actorId)
  })

  /** 验证已覆盖参数展示徽标、修改人名称与旧值。 */
  it('已覆盖的项亮徽标并写清改动人与旧值', async () => {
    const wrapper = await render([
      item({
        overridden: true,
        updatedBy: '0196c034-7042-7123-b10a-1b96ed0ff612',
        updatedByName: 'ops',
        previousValue: true,
      }),
    ])
    expect(wrapper.text()).toContain('已覆盖')
    expect(wrapper.text()).toContain('ops')
  })
})

/** 运行参数弹窗危险变更确认测试。 */
describe('危险方向确认', () => {
  /** 验证关闭总开关前必须原样输入确认词才能提交保存。 */
  it('⚠ 关总开关要求原样输入确认词，随手点不出去', async () => {
    const save = vi
      .spyOn(runtimeApi, 'saveRuntimeParams')
      .mockResolvedValue([item({ value: false })])
    const wrapper = await render([item()])

    await fieldSwitch(wrapper, 'enabled').trigger('click')
    await wrapper.find('[data-test="runtime-params-save"]').trigger('click')
    await flushPromises()

    expect(save).not.toHaveBeenCalled()
    expect(wrapper.find('[data-test="danger-confirm"]').exists()).toBe(true)
    const okButton = wrapper.find('[data-test="danger-confirm-ok"]')
    expect(okButton.attributes('disabled')).toBeDefined()

    await wrapper
      .find('[data-test="danger-confirm-input"] input, input')
      .setValue('我已确认')
    await wrapper.find('[data-test="danger-confirm-ok"]').trigger('click')
    await flushPromises()

    expect(save).toHaveBeenCalledWith('archive', { enabled: false })
  })

  /** 验证安全方向变更无需二次确认直接保存。 */
  it('安全方向（由关改开）不弹确认，直接保存', async () => {
    const save = vi
      .spyOn(runtimeApi, 'saveRuntimeParams')
      .mockResolvedValue([item({ value: true })])
    const wrapper = await render([item({ value: false })])

    await fieldSwitch(wrapper, 'enabled').trigger('click')
    await wrapper.find('[data-test="runtime-params-save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="danger-confirm"]').exists()).toBe(false)
    expect(save).toHaveBeenCalledWith('archive', { enabled: true })
  })
})

/** 运行参数生效档位提示测试。 */
describe('生效档位提示', () => {
  /** 验证修改下次重连档位参数后展示未即时生效提示。 */
  it('⚠ 改了下次重连档的项，保存后要说「还没生效」', async () => {
    const reconnect = item({
      section: 'collect',
      key: 'fast_probe',
      label: '快速探测',
      tier: 'reconnect',
      danger: null,
      value: false,
      defaultValue: false,
    })
    vi.spyOn(runtimeApi, 'saveRuntimeParams').mockResolvedValue([
      { ...reconnect, value: true, overridden: true },
    ])
    const wrapper = await render([reconnect])

    await fieldSwitch(wrapper, 'fast_probe').trigger('click')
    await wrapper.find('[data-test="runtime-params-save"]').trigger('click')
    await flushPromises()

    expect(wrapper.find('[data-test="reconnect-notice"]').exists()).toBe(true)
  })
})

/** 运行参数弹窗权限控制测试。 */
describe('权限', () => {
  /** 验证只读账号可查看参数值但隐藏保存与恢复默认按钮。 */
  it('只读账号看得到取值，但没有保存与恢复默认', async () => {
    signIn(['collect:view'])
    const wrapper = await render([item()])
    expect(wrapper.find('[data-test="runtime-params-save"]').exists()).toBe(
      false,
    )
    expect(wrapper.text()).not.toContain('恢复默认')
  })
})

/** 运行参数文本编辑、定位聚焦与重启档恢复默认测试。 */
describe('文本输入、定位聚焦与重启档恢复默认', () => {
  /** 验证文本项编辑保存、定位项置顶高亮及草稿恢复默认值。 */
  it('文本项通过输入框编辑，focusKey 置顶并高亮，可一键恢复草稿默认值', async () => {
    const save = vi.spyOn(runtimeApi, 'saveRuntimeParams').mockResolvedValue([
      item({
        section: 'assistant',
        key: 'default_model',
        envName: 'ASSISTANT_DEFAULT_MODEL',
        writeCode: 'assistant:manage',
        label: '默认模型',
        kind: 'text',
        tier: 'restart',
        danger: null,
        value: 'qwen-plus',
        defaultValue: '',
        overridden: true,
      }),
    ])
    signIn(['assistant:manage'])
    vi.spyOn(runtimeApi, 'listRuntimeParams').mockResolvedValue([
      item({
        section: 'assistant',
        key: 'max_steps',
        envName: 'ASSISTANT_MAX_STEPS',
        writeCode: 'assistant:manage',
        label: '最大步数',
        kind: 'int',
        tier: 'restart',
        danger: null,
        value: 8,
        defaultValue: 8,
      }),
      item({
        section: 'assistant',
        key: 'default_model',
        envName: 'ASSISTANT_DEFAULT_MODEL',
        writeCode: 'assistant:manage',
        label: '默认模型',
        kind: 'text',
        tier: 'restart',
        danger: null,
        value: 'gpt-4o',
        defaultValue: '',
        overridden: true,
      }),
    ])
    const wrapper = mount(RuntimeParamsDialog, {
      props: {
        modelValue: true,
        section: 'assistant',
        title: 'AI 助手运行参数',
        intro: '重启 AI 服务后生效。',
        focusKey: 'default_model',
      },
      attachTo: document.body,
      global: { stubs: { Teleport: true } },
    })
    await flushPromises()

    const rows = wrapper.findAll('[data-focused="true"]')
    expect(rows).toHaveLength(1)
    expect(rows[0]?.text()).toContain('默认模型')
    expect(rows[0]?.text()).toContain('默认 空')

    const textInput = wrapper.get<HTMLInputElement>(
      'input[data-test="field-default_model"]',
    )
    await textInput.setValue('qwen-plus')
    await wrapper.get('[data-test="runtime-params-save"]').trigger('click')
    await flushPromises()

    expect(save).toHaveBeenCalledWith('assistant', {
      default_model: 'qwen-plus',
    })
    expect(wrapper.find('[data-test="restart-notice"]').exists()).toBe(true)

    const useDefault = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === '使用默认值')
    expect(useDefault).toBeDefined()
    await useDefault?.trigger('click')
    await flushPromises()
    expect(
      wrapper.get<HTMLInputElement>('input[data-test="field-default_model"]')
        .element.value,
    ).toBe('')
  })

  /** 验证恢复默认已覆盖的重启档位参数后展示需重启提示。 */
  it('恢复默认已覆盖的重启档项后会提示需重启生效', async () => {
    const restartItem = item({
      section: 'knowledge',
      key: 'embedding_dimensions',
      envName: 'KNOWLEDGE_EMBEDDING_DIMENSIONS',
      writeCode: 'knowledge:manage',
      label: '向量维数',
      kind: 'int',
      tier: 'restart',
      danger: null,
      value: 1536,
      defaultValue: 1024,
      overridden: true,
    })
    signIn(['knowledge:manage'])
    const reset = vi
      .spyOn(runtimeApi, 'resetRuntimeParams')
      .mockResolvedValue([{ ...restartItem, value: 1024, overridden: false }])
    const wrapper = await render([restartItem])

    const resetButton = wrapper
      .findAll('button')
      .find((button) => button.text().trim() === '恢复默认')
    expect(resetButton).toBeDefined()
    await resetButton?.trigger('click')
    await flushPromises()

    expect(reset).toHaveBeenCalledWith('archive')
    expect(wrapper.find('[data-test="restart-notice"]').exists()).toBe(true)
  })
})
