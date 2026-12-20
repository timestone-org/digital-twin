/** @fileoverview 来源表单只接受平台路径与明确的资料可见性确认。 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type { VueWrapper } from '@vue/test-utils'
import KnowledgeSourceForm from '@/pages/Knowledge/components/KnowledgeSourceForm.vue'

enableAutoUnmount(afterEach)
afterEach(() => vi.unstubAllGlobals())

/**
 * 在来源表单中按文本查找按钮，未找到时抛出错误。
 * @param wrapper 组件挂载包装器
 * @param label 按钮完整文本
 */
function buttonOf(wrapper: VueWrapper, label: string) {
  const button = wrapper.findAll('button').find((one) => one.text() === label)
  if (button === undefined) throw new Error(`找不到按钮 ${label}`)
  return button
}

/**
 * 构造统一信封格式的成功 JSON 响应。
 * @param data 响应载荷数据
 */
function reply(data: unknown): Response {
  return Response.json({ code: 0, message: 'ok', trace_id: 'fixture', data })
}

/** 挂载来源表单并填入有效的默认名称与平台路径。 */
async function validForm() {
  const wrapper = mount(KnowledgeSourceForm, {
    props: { isBusy: false, baseId: 'first-base' },
  })
  await wrapper.get('input[name="source-name"]').setValue(' 平台台账 ')
  await wrapper
    .get('input[name="source-path"]')
    .setValue('/api/v1/platform/dataset-tables')
  return wrapper
}

/** 平台来源表单配置与校验测试。 */
describe('平台来源配置', () => {
  /** 验证选择台账目录预设后可试读记录且保存仍需确认。 */
  it('选用台账目录后可试读当前账号读取的一条记录，保存仍需确认', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
      reply({
        sample: {
          id: 'dataset-42',
          title: '设备检修台账',
          is_title_fallback: false,
        },
      }),
    )
    vi.stubGlobal('fetch', fetcher)
    const wrapper = mount(KnowledgeSourceForm, {
      props: { isBusy: false, baseId: 'first-base' },
    })
    await buttonOf(wrapper, '台账目录').trigger('click')
    await buttonOf(wrapper, '试读一条记录').trigger('click')
    await flushPromises()

    const request = fetcher.mock.calls[0]
    expect(request?.[0]).toBe(
      '/api/v1/knowledge/knowledge-bases/first-base/sources:preview',
    )
    expect(request?.[1]?.method).toBe('POST')
    const body = request?.[1]?.body
    if (typeof body !== 'string') throw new Error('试读请求缺少 JSON')
    expect(JSON.parse(body)).toEqual({
      path: '/api/v1/platform/dataset-tables',
      id_field: 'id',
      title_field: 'name',
      page_param: 'page',
      size_param: 'size',
    })
    expect(wrapper.text()).toContain('dataset-42')
    expect(wrapper.text()).toContain('设备检修台账')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(buttonOf(wrapper, '添加来源').attributes('disabled')).toBeDefined()
  })

  /** 验证试读失败指出行标识错误且修改后清除错误并可重试。 */
  it('试读标明错误的行标识字段，修改后清除错误并可重新试读', async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        Response.json(
          {
            code: 42305,
            message: '来源记录缺少有效的行标识，请检查行标识字段。',
            trace_id: 'fixture',
            data: null,
          },
          { status: 422 },
        ),
      )
      .mockResolvedValueOnce(reply({ sample: null }))
    vi.stubGlobal('fetch', fetcher)
    const wrapper = await validForm()
    const trial = buttonOf(wrapper, '试读一条记录')
    await trial.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('行标识字段')

    await wrapper.get('input[name="source-id-field"]').setValue('id')
    expect(wrapper.find('[role="alert"]').exists()).toBe(false)
    await trial.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('未读到可供核对的样例')
  })

  /** 验证切换预设会中止旧试读且晚到结果不会覆盖当前样例。 */
  it('换预设后中止旧试读，晚到的旧样例不能覆盖新配置', async () => {
    /** 占位的旧试读响应结算函数。 */
    let finishOld: (response: Response) => void = () => undefined
    const old = new Promise<Response>((resolve) => {
      finishOld = resolve
    })
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(old)
      .mockResolvedValueOnce(
        reply({
          sample: { id: 'ac-51', title: 'ac-51', is_title_fallback: true },
        }),
      )
    vi.stubGlobal('fetch', fetcher)
    const wrapper = await validForm()
    const trial = buttonOf(wrapper, '试读一条记录')
    await trial.trigger('click')
    const firstSignal = fetcher.mock.calls[0]?.[1]?.signal
    expect(firstSignal?.aborted).toBe(false)
    await buttonOf(wrapper, '空调台账').trigger('click')
    expect(firstSignal?.aborted).toBe(true)
    expect(
      wrapper.get<HTMLInputElement>('input[name="source-path"]').element.value,
    ).toBe('/api/v1/platform/ac-units')
    expect(
      wrapper.get<HTMLInputElement>('input[name="source-name"]').element.value,
    ).toBe(' 平台台账 ')
    await trial.trigger('click')
    await flushPromises()
    finishOld(
      reply({
        sample: { id: 'old', title: '过期样例', is_title_fallback: false },
      }),
    )
    await flushPromises()
    expect(wrapper.text()).toContain('样例标识 ac-51')
    expect(wrapper.text()).toContain('沿用行标识')
    expect(wrapper.text()).not.toContain('过期样例')
  })

  /** 验证切换至其他平台来源后须重新确认可见范围。 */
  it('换成不同平台来源时需要重新确认该来源的资料可见范围', async () => {
    const wrapper = await validForm()
    const consent = wrapper.get('input[type="checkbox"]')
    await consent.setValue(true)
    expect(buttonOf(wrapper, '添加来源').attributes('disabled')).toBeUndefined()
    await buttonOf(wrapper, '空调台账').trigger('click')
    expect(buttonOf(wrapper, '添加来源').attributes('disabled')).toBeDefined()
    await consent.setValue(true)
    expect(buttonOf(wrapper, '添加来源').attributes('disabled')).toBeUndefined()
  })

  /** 验证勾选确认后才允许提交并携带全部已声明字段。 */
  it('必须明确确认资料可见范围，提交所有已声明字段', async () => {
    const wrapper = await validForm()
    const save = buttonOf(wrapper, '添加来源')
    expect(save.attributes('disabled')).toBeDefined()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await save.trigger('click')
    expect(wrapper.emitted('submit')).toEqual([
      [
        '平台台账',
        {
          path: '/api/v1/platform/dataset-tables',
          id_field: 'row_id',
          title_field: '',
          page_param: 'page',
          size_param: 'size',
        },
      ],
    ])
  })

  /** 验证非法路径及非平台资源路径均被拒绝。 */
  it.each([
    'https://example.invalid/',
    '//example.invalid/a',
    '/api/v1/auth/users',
    '/api/v1/platform/a?token=x',
    '/api/v1/platform/a#x',
    '/api/v1/platform/../a',
    '/api/v1/platform/%2e%2e/a',
    '/api/v1/platform//a',
  ])('拒绝平台资源路径以外的 %s', async (path) => {
    const wrapper = await validForm()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('input[name="source-path"]').setValue(path)
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.text()).toContain('不含域名')
  })

  /** 验证新建时拒绝游标分页的台账记录接口并禁用试读。 */
  it('拒绝目前无法分页读取的台账记录游标接口', async () => {
    const wrapper = await validForm()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper
      .get('input[name="source-path"]')
      .setValue('/api/v1/platform/dataset-tables/table-id/records')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.text()).toContain('不能读取使用 after 游标')
    expect(
      buttonOf(wrapper, '试读一条记录').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证编辑已有旧游标来源时仍可改名但明确禁用试读。 */
  it('已保存的旧游标来源仍可维护名称，明确提示不能试读', async () => {
    const wrapper = mount(KnowledgeSourceForm, {
      props: {
        isBusy: false,
        baseId: 'first-base',
        source: {
          id: 'legacy',
          baseId: 'first-base',
          name: '旧游标来源',
          kind: 'platform',
          config: { path: '/api/v1/platform/dataset-tables/table-id/records' },
          lastSyncedAt: null,
          lastError: '',
        },
      },
    })
    expect(wrapper.text()).toContain('不能读取使用 after 游标')
    expect(
      buttonOf(wrapper, '试读一条记录').attributes('disabled'),
    ).toBeDefined()
    await wrapper.get('input[name="source-name"]').setValue('重命名旧来源')
    await buttonOf(wrapper, '保存来源').trigger('click')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toBe('重命名旧来源')
  })

  /** 验证页码与大小参数重名或行标识为空时阻止提交。 */
  it('不接受互相覆盖的页码/大小参数，或空行标识', async () => {
    const wrapper = await validForm()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('input[name="source-size-param"]').setValue('page')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(wrapper.text()).toContain('参数名不能相同')
    await wrapper.get('input[name="source-size-param"]').setValue('size')
    await wrapper.get('input[name="source-id-field"]').setValue(' ')
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
  })

  /** 验证名称长度按 Unicode 字符数限制为 120。 */
  it('名称边界按后端120个Unicode字符，而非UTF16长度', async () => {
    const wrapper = await validForm()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.get('input[name="source-name"]').setValue('X'.repeat(121))
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    await wrapper.get('input[name="source-name"]').setValue('😀'.repeat(120))
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')?.[0]?.[0]).toBe('😀'.repeat(120))
    expect(
      wrapper.get('input[name="source-path"]').attributes('placeholder'),
    ).toContain('dataset-tables')
  })

  /** 验证提交期间禁用输入并阻止重复提交且通知草稿状态。 */
  it('提交期间锁住输入，Enter不能重复提交；告知外层草稿保护', async () => {
    const wrapper = await validForm()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await wrapper.setProps({ isBusy: true })
    await wrapper.get('form').trigger('submit')
    expect(wrapper.emitted('submit')).toBeUndefined()
    expect(
      wrapper
        .findAll('input')
        .every((input) => input.attributes('disabled') !== undefined),
    ).toBe(true)
    expect(wrapper.emitted('dirty')?.at(-1)).toEqual([true])
  })
})
