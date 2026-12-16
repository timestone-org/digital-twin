/**
 * @fileoverview 特效插件目录、导入弹窗、版本元信息、保存卡片与变量模拟条组件单测。
 */
import type {
  EffectPlugin,
  EffectPluginDetail,
  EffectPluginImportResult,
  EffectPluginPreset,
  EffectPluginVersion,
  ModelEffectVariable,
} from '@dt/contracts'
import {
  DtButton,
  DtFilePicker,
  DtIconButton,
  DtInput,
  DtModal,
  DtNumberInput,
  DtSelect,
  DtSwitch,
} from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent } from 'vue'

import type * as EffectPluginsApi from '@/api/effectPlugins'
import { MAX_EFFECT_PLUGIN_ZIP_BYTES } from '@/api/effectPlugins'
import EffectPluginCatalog from '@/pages/Assets/components/EffectPluginCatalog.vue'
import EffectPluginImportDialog from '@/pages/Assets/components/EffectPluginImportDialog.vue'
import EffectPluginMetaPanel from '@/pages/Assets/components/EffectPluginMetaPanel.vue'
import EffectPluginSaveCard from '@/pages/Assets/components/EffectPluginSaveCard.vue'
import EffectPluginSimBar from '@/pages/Assets/components/EffectPluginSimBar.vue'

const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  listEffectPlugins: vi.fn<typeof EffectPluginsApi.listEffectPlugins>(),
  importEffectPlugin: vi.fn<typeof EffectPluginsApi.importEffectPlugin>(),
}))

vi.mock('@dt/ui', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useToast: () => ({ success: mocks.toastSuccess, info: vi.fn() }),
}))

vi.mock('@/api/effectPlugins', async (importOriginal) => ({
  ...(await importOriginal<typeof EffectPluginsApi>()),
  listEffectPlugins: mocks.listEffectPlugins,
  importEffectPlugin: mocks.importEffectPlugin,
}))

const StudioStub = defineComponent({
  name: 'EffectPluginStudioDialog',
  props: {
    modelValue: { type: Boolean, required: true },
    pluginId: { type: String, default: null },
    canManagePlugins: { type: Boolean, required: true },
    canManageAssets: { type: Boolean, required: true },
  },
  emits: ['update:modelValue', 'changed'],
  template:
    '<div data-test="studio-stub" :data-plugin-id="pluginId ?? \'\'" />',
})

function makePlugin(overrides: Partial<EffectPlugin> = {}): EffectPlugin {
  return {
    id: 'p-1',
    slug: 'industrial.tank-level',
    name: '液位着色器',
    description: '三维液位柱效果',
    category: 'fluid',
    source: 'uploaded',
    runtime: 'shader',
    status: 'published',
    latestVersion: '1.0.0',
    tags: ['液位'],
    thumbnailUrl: '',
    referenceCount: 2,
    latestManifest: { entry: 'shader.json' },
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

function makeVersion(
  overrides: Partial<EffectPluginVersion> = {},
): EffectPluginVersion {
  return {
    id: 'v-1',
    pluginId: 'p-1',
    version: '1.0.0',
    apiVersion: 1,
    runtime: 'shader',
    status: 'draft',
    entryFile: 'shader.json',
    packageSizeBytes: 2048,
    checksum: 'sha256-deadbeef',
    manifest: {
      author: 'dt-team',
      license: 'MIT',
    },
    files: [
      {
        path: 'shader.json',
        sizeBytes: 512,
        contentType: 'application/json',
        sha256: 'deadbeef',
      },
    ],
    releaseNotes: '首次提交草稿',
    publicBaseUrl: '',
    referenceCount: 0,
    publishedAt: null,
    createdAt: '2026-12-16T00:00:00Z',
    updatedAt: '2026-12-16T00:00:00Z',
    createdBy: 'admin',
    ...overrides,
  }
}

afterEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
})

describe('EffectPluginCatalog', () => {
  it('加载卡片与表格双视图、支持多维筛选与清空、并能打开导入与试演台', async () => {
    const uploaded = makePlugin()
    const builtin = makePlugin({
      id: 'p-2',
      slug: 'builtin.airflow',
      name: '内置风道',
      description: '',
      source: 'builtin',
      runtime: 'declarative',
      status: 'published',
      referenceCount: 0,
    })
    mocks.listEffectPlugins.mockResolvedValue({
      items: [uploaded, builtin],
      page: 1,
      size: 100,
      total: 2,
      esmEnabled: true,
    })

    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: true, canManageAssets: true },
      global: {
        stubs: {
          teleport: true,
          EffectPluginStudioDialog: StudioStub,
        },
      },
    })
    await flushPromises()

    expect(wrapper.text()).toContain('共 2 个特效插件')
    expect(wrapper.text()).toContain('液位着色器')
    expect(wrapper.text()).toContain('暂无插件说明')
    expect(wrapper.text()).toContain('系统内置')
    expect(wrapper.text()).toContain('用户导入')

    // 卡片点击「试演与配置」打开试演台，触发 changed 与关闭
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('试演与配置'))
      ?.trigger('click')
    const studio = wrapper.findComponent(StudioStub)
    expect(studio.props('modelValue')).toBe(true)
    expect(studio.props('pluginId')).toBe('p-1')

    studio.vm.$emit('changed')
    studio.vm.$emit('update:modelValue', true)
    expect(studio.props('pluginId')).toBe('p-1')
    studio.vm.$emit('update:modelValue', false)
    await flushPromises()
    expect(studio.props('modelValue')).toBe(false)

    // 切换到表格视图覆盖全部 cell-* 插槽并点击名称与操作按钮
    await wrapper.get('button[aria-label="表格视图"]').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('试演配置')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '液位着色器')
      ?.trigger('click')
    expect(studio.props('pluginId')).toBe('p-1')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('试演配置'))
      ?.trigger('click')
    expect(studio.props('modelValue')).toBe(true)

    // 工具栏筛选（关键词、分类、运行时、来源）与清空筛选、手动刷新
    const searchInput = wrapper.findComponent(DtInput)
    searchInput.vm.$emit('update:modelValue', '风道')
    searchInput.vm.$emit('enter')
    await flushPromises()

    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'fluid')
    selects[1]?.vm.$emit('update:modelValue', 'shader')
    selects[2]?.vm.$emit('update:modelValue', 'uploaded')
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({
        q: '风道',
        category: 'fluid',
        runtime: 'shader',
        source: 'uploaded',
      }),
      expect.any(AbortSignal),
    )

    // 筛选条件下空结果展示匹配为空文案
    mocks.listEffectPlugins.mockResolvedValueOnce({
      items: [],
      page: 1,
      size: 100,
      total: 0,
      esmEnabled: true,
    })
    await wrapper.findComponent(DtIconButton).get('button').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('未找到匹配的特效插件')

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('清空筛选'))
      ?.trigger('click')
    await flushPromises()

    // 打开导入弹窗并处理 imported 事件自动打开试演台
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('导入插件包'))
      ?.trigger('click')
    const importDlg = wrapper.findComponent(EffectPluginImportDialog)
    expect(importDlg.props('modelValue')).toBe(true)
    const importedResult: EffectPluginImportResult = {
      plugin: makePlugin({ id: 'p-new', name: '新插件' }),
      version: makeVersion({ pluginId: 'p-new' }),
      securityWarnings: [],
    }
    importDlg.vm.$emit('imported', importedResult)
    await flushPromises()
    expect(studio.props('pluginId')).toBe('p-new')
    wrapper.unmount()
  })

  it('渲染分页器，支持翻页与修改每页条数并在筛选变更时回到第 1 页', async () => {
    mocks.listEffectPlugins.mockResolvedValue({
      items: [makePlugin({ id: 'p-1', name: '第一页插件' })],
      page: 1,
      size: 20,
      total: 25,
      esmEnabled: true,
    })
    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: true, canManageAssets: true },
      global: {
        stubs: {
          teleport: true,
          EffectPluginStudioDialog: StudioStub,
        },
      },
    })
    await flushPromises()

    const nav = wrapper.get('nav[aria-label="分页"]')
    expect(nav.text()).toContain('第 1–20 条，共 25 条')

    mocks.listEffectPlugins.mockResolvedValueOnce({
      items: [makePlugin({ id: 'p-21', name: '第二页插件' })],
      page: 2,
      size: 20,
      total: 25,
      esmEnabled: true,
    })
    const nextBtn = nav
      .findAll('button')
      .find((node) => node.text().includes('下一页'))
    await nextBtn?.trigger('click')
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({ page: 2, size: 20 }),
      expect.any(AbortSignal),
    )
    expect(wrapper.text()).toContain('第二页插件')

    // 切换分类筛选自动重置回第 1 页
    const selects = wrapper.findAllComponents(DtSelect)
    selects[0]?.vm.$emit('update:modelValue', 'fluid')
    await flushPromises()
    expect(mocks.listEffectPlugins).toHaveBeenLastCalledWith(
      expect.objectContaining({ category: 'fluid', page: 1, size: 20 }),
      expect.any(AbortSignal),
    )
    wrapper.unmount()
  })

  it('无管理权限时隐藏导入入口并在加载失败时支持重试', async () => {
    mocks.listEffectPlugins.mockRejectedValueOnce(new Error('目录服务异常'))
    const wrapper = mount(EffectPluginCatalog, {
      props: { canManagePlugins: false, canManageAssets: false },
      global: {
        stubs: {
          teleport: true,
          EffectPluginStudioDialog: StudioStub,
        },
      },
    })
    await flushPromises()

    expect(wrapper.get('[role="alert"]').text()).toContain('目录服务异常')
    expect(wrapper.findComponent(EffectPluginImportDialog).exists()).toBe(false)
    expect(wrapper.text()).not.toContain('导入插件包')

    mocks.listEffectPlugins.mockResolvedValueOnce({
      items: [],
      page: 1,
      size: 100,
      total: 0,
      esmEnabled: true,
    })
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('重试'))
      ?.trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('等待管理员导入并发布三维特效插件')
    wrapper.unmount()
  })
})

describe('EffectPluginImportDialog', () => {
  it('校验超限文件、展示 ESM 禁用提示、提交导入并处理异常与重开重置', async () => {
    const wrapper = mount(EffectPluginImportDialog, {
      props: { modelValue: true, esmEnabled: false },
      global: { stubs: { teleport: true } },
    })
    expect(wrapper.text()).toContain('PLATFORM_EFFECT_PLUGIN_ESM_ENABLED=false')

    const picker = wrapper.findComponent(DtFilePicker)
    // 选择空数组保持禁用
    picker.vm.$emit('select', [])
    await flushPromises()
    const submitBtn = () =>
      wrapper
        .findAllComponents(DtButton)
        .find((b) => b.text().includes('开始校验并导入'))
    expect(submitBtn()?.props('disabled')).toBe(true)

    // 选择超限文件报错
    const huge = new File(
      [new Uint8Array(MAX_EFFECT_PLUGIN_ZIP_BYTES + 1)],
      'huge.dtefx.zip',
    )
    picker.vm.$emit('select', [huge])
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('超出 5 MiB 上限')
    expect(submitBtn()?.props('disabled')).toBe(true)

    // 选择有效文件、填写版本说明与自动发布开关
    const valid = new File(['PK\x03\x04'], 'tank.dtefx.zip', {
      type: 'application/zip',
    })
    picker.vm.$emit('select', [valid])
    wrapper.findComponent(DtInput).vm.$emit('update:modelValue', '首发说明')
    wrapper.findComponent(DtSwitch).vm.$emit('update:modelValue', true)
    await flushPromises()
    expect(wrapper.text()).toContain('tank.dtefx.zip')

    // 首次提交失败（Error 与非 Error 两条分支）
    mocks.importEffectPlugin.mockRejectedValueOnce(new Error('校验未通过'))
    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('校验未通过')

    mocks.importEffectPlugin.mockRejectedValueOnce('unknown-err')
    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('导入特效插件包失败')

    // 成功提交：弹 toast、派发 imported 与关闭弹窗
    const importRes: EffectPluginImportResult = {
      plugin: makePlugin(),
      version: makeVersion({ version: '1.2.0' }),
      securityWarnings: [],
    }
    mocks.importEffectPlugin.mockResolvedValueOnce(importRes)
    await submitBtn()?.trigger('click')
    await flushPromises()
    expect(mocks.importEffectPlugin).toHaveBeenLastCalledWith(valid, {
      autoPublish: true,
      releaseNotes: '首发说明',
    })
    expect(mocks.toastSuccess).toHaveBeenCalledWith(
      '已导入特效插件「液位着色器」v1.2.0',
    )
    expect(wrapper.emitted('imported')).toEqual([[importRes]])
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([false])

    // 取消与模态框关闭事件、重新打开时清空草稿状态
    await wrapper.setProps({ modelValue: false })
    await wrapper.setProps({ modelValue: true, esmEnabled: true })
    await flushPromises()
    expect(wrapper.text()).not.toContain('PLATFORM_EFFECT_PLUGIN_ESM_ENABLED')
    expect(wrapper.text()).toContain('尚未选择文件')

    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '取消')
      ?.trigger('click')
    wrapper.findComponent(DtModal).vm.$emit('update:modelValue', false)
    expect(
      wrapper.emitted('update:modelValue')?.filter((e) => e[0] === false)
        .length,
    ).toBeGreaterThanOrEqual(3)
    wrapper.unmount()
  })
})

describe('EffectPluginMetaPanel', () => {
  it('版本模式按版本状态与权限展示发布/弃用/停用/删除按钮并派发动作', async () => {
    const draftVer = makeVersion({
      id: 'v1',
      version: '1.0.0',
      status: 'draft',
    })
    const pubVer = makeVersion({
      id: 'v2',
      version: '1.1.0',
      status: 'published',
      releaseNotes: '',
    })
    const disabledVer = makeVersion({
      id: 'v3',
      version: '1.2.0',
      status: 'disabled',
      referenceCount: 3,
    })
    const detail: EffectPluginDetail = {
      ...makePlugin(),
      versions: [draftVer, pubVer, disabledVer],
    }

    const wrapper = mount(EffectPluginMetaPanel, {
      props: {
        mode: 'versions',
        detail,
        activeVersion: draftVer,
        canManagePlugins: true,
        busy: false,
      },
    })
    expect(wrapper.text()).toContain('首次提交草稿')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('发布为正式版'))
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().trim() === '停用')
      ?.trigger('click')
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('删除版本'))
      ?.trigger('click')
    expect(wrapper.emitted('action')).toEqual([
      ['publish'],
      ['disable'],
      ['delete'],
    ])

    // 切换到已发布版本展示「标记弃用」
    await wrapper.setProps({ activeVersion: pubVer })
    await wrapper
      .findAllComponents(DtButton)
      .find((b) => b.text().includes('标记弃用'))
      ?.trigger('click')
    expect(wrapper.emitted('action')?.at(-1)).toEqual(['deprecate'])

    // 已停用且被引用时隐藏停用、禁用删除
    await wrapper.setProps({ activeVersion: disabledVer })
    expect(
      wrapper
        .findAllComponents(DtButton)
        .some((b) => b.text().trim() === '停用'),
    ).toBe(false)
    expect(
      wrapper
        .findAllComponents(DtButton)
        .find((b) => b.text().includes('删除版本'))
        ?.props('disabled'),
    ).toBe(true)

    // 内置插件或无权限时不渲染治理按钮
    await wrapper.setProps({ canManagePlugins: false })
    expect(wrapper.findAllComponents(DtButton)).toHaveLength(0)
  })

  it('清单模式展示元信息、包内文件并在缺省字段与内置来源时正确兜底', async () => {
    const ver = makeVersion()
    const detail: EffectPluginDetail = {
      ...makePlugin({ source: 'uploaded' }),
      versions: [ver],
    }
    const wrapper = mount(EffectPluginMetaPanel, {
      props: {
        mode: 'info',
        detail,
        activeVersion: ver,
        canManagePlugins: false,
        busy: false,
      },
    })
    expect(wrapper.text()).toContain('industrial.tank-level')
    expect(wrapper.text()).toContain('用户导入')
    expect(wrapper.text()).toContain('dt-team / MIT')
    expect(wrapper.text()).toContain('shader.json')

    await wrapper.setProps({
      detail: { ...detail, source: 'builtin' },
      activeVersion: null,
    })
    expect(wrapper.text()).toContain('系统内置')
    expect(wrapper.text()).toContain('未填写 / 未填写')
  })
})

describe('EffectPluginSaveCard', () => {
  it('覆盖未选模型、未发布版本与可保存状态下的输入和保存派发', async () => {
    const wrapper = mount(EffectPluginSaveCard, {
      props: {
        modelName: null,
        versionStatus: 'published',
        schemeName: '方案A',
        canSave: false,
        saving: false,
      },
    })
    expect(wrapper.text()).toContain('预览承载对象')

    await wrapper.setProps({ modelName: '空调.glb', versionStatus: 'draft' })
    expect(wrapper.text()).toContain('草稿')

    await wrapper.setProps({ versionStatus: null })
    expect(wrapper.text()).toContain('请先在「版本与发布」中发布')

    await wrapper.setProps({ versionStatus: 'published', canSave: true })
    wrapper.findComponent(DtInput).vm.$emit('update:modelValue', '新方案名')
    await wrapper.findComponent(DtButton).trigger('click')
    expect(wrapper.emitted('update:schemeName')).toEqual([['新方案名']])
    expect(wrapper.emitted('save')).toEqual([[]])
  })
})

describe('EffectPluginSimBar', () => {
  it('支持快捷预设触发与布尔/数值实时变量模拟，并处理空态', async () => {
    const emptyW = mount(EffectPluginSimBar, {
      props: { variables: [], modelValue: {} },
    })
    expect(emptyW.text().trim()).toBe('')

    const presets: EffectPluginPreset[] = [
      {
        key: 'high',
        label: '高负荷',
        description: '',
        config: { color: '#ff0000' },
        variableValues: { level: 95 },
      },
    ]
    const variables: ModelEffectVariable[] = [
      {
        key: 'alarm',
        label: '告警',
        unit: '',
        kind: 'boolean',
        defaultValue: false,
        min: null,
        max: null,
        step: null,
        description: '',
        options: [],
      },
      {
        key: 'level',
        label: '液位',
        unit: '%',
        kind: 'number',
        defaultValue: 50,
        min: 0,
        max: 100,
        step: 5,
        description: '',
        options: [],
      },
      {
        key: 'raw',
        label: '无单位数',
        unit: '',
        kind: 'number',
        defaultValue: 10,
        min: null,
        max: null,
        step: null,
        description: '',
        options: [],
      },
    ]

    const wrapper = mount(EffectPluginSimBar, {
      props: {
        presets,
        variables,
        modelValue: { alarm: 1, level: 50 },
      },
    })
    await wrapper.findComponent(DtButton).trigger('click')
    expect(wrapper.emitted('applyPreset')).toEqual([[presets[0]]])

    const sw = wrapper.findComponent(DtSwitch)
    sw.vm.$emit('update:modelValue', false)
    sw.vm.$emit('update:modelValue', true)
    const numInputs = wrapper.findAllComponents(DtNumberInput)
    expect(numInputs[0]?.props('label')).toBe('液位（%）')
    expect(numInputs[1]?.props('label')).toBe('无单位数')
    numInputs[0]?.vm.$emit('update:modelValue', 80)
    numInputs[1]?.vm.$emit('update:modelValue', undefined)

    expect(wrapper.emitted('update:modelValue')).toEqual([
      [{ alarm: 0, level: 50 }],
      [{ alarm: 1, level: 50 }],
      [{ alarm: 1, level: 80 }],
      [{ alarm: 1, level: 50, raw: 0 }],
    ])
  })
})
