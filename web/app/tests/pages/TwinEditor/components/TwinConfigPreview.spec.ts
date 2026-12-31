/** @fileoverview 验证配置预览随选中状态切换、保持弹窗宿主并隔离临时预览命令。 */
import { TwinScene } from '@dt/three-core'
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinFocusView } from '@dt/twin-config'
import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, expect, it, vi } from 'vitest'
import { DtSegmented } from '@dt/ui'
import TwinPreviewControls from '@/pages/TwinEditor/components/TwinPreviewControls.vue'
import TwinPreviewData from '@/pages/TwinEditor/components/TwinPreviewData.vue'
import TwinConfigPreview from '@/pages/TwinEditor/components/TwinConfigPreview.vue'
vi.mock('@dt/three-core', async () => {
  const { defineComponent } = await import('vue')
  return {
    TwinPanelPreview: defineComponent({
      name: 'PanelPreview',
      props: { panel: Object, values: Object },
      template: '<div data-test="card" />',
    }),
    TwinScene: defineComponent({
      name: 'PreviewScene',
      props: {
        config: Object,
        values: Object,
        previewNodes: Array,
        previewAction: Object,
        preview: Object,
        focusView: Object,
      },
      template: '<div data-test="scene" />',
    }),
  }
})
const config = normalizeTwinConfig({
  parts: [{ id: 'pump', nodes: ['pump-mesh'] }],
  cameras: [{ id: 'view', position: [1, 2, 3], target: [0, 0, 0] }],
})

beforeEach(() => localStorage.setItem('dt.twin-editor.preview', '1'))

/** 验证首次进入仅加载主场景并在主动试播时打开预览。 */
it('首次进入只加载主场景，主动试播时打开预览', async () => {
  localStorage.removeItem('dt.twin-editor.preview')
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'model' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  expect(wrapper.findComponent(TwinScene).exists()).toBe(false)
  expect(wrapper.get('[aria-label="打开配置预览"]').text()).toContain(
    '配置预览',
  )
  await wrapper.setProps({
    animation: { name: '风扇', duration: 2, nodes: [], ambiguous: false },
    testMode: 'play',
  })
  wrapper.vm.showConfiguration()
  await flushPromises()
  expect(wrapper.findComponent(TwinScene).exists()).toBe(true)
  wrapper.unmount()
})

/** 验证收起预览后切换选中或重开编辑器仍保持收起状态。 */
it('收起后换选中不再弹回来，下次打开编辑器也还收着', async () => {
  const props = {
    node: null,
    config,
    selection: { kind: 'parts' as const, id: 'pump' },
    animation: null,
    testMode: 'live' as const,
    bindings: [],
    readBinding: () => () => ({ state: 'pending' as const }),
  }
  const wrapper = mount(TwinConfigPreview, {
    props,
    global: { stubs: { TwinRuntimePreview: true } },
  })
  await wrapper.get('[aria-label="关闭配置预览"]').trigger('click')
  await wrapper.setProps({ selection: { kind: 'cameras', id: 'view' } })
  await flushPromises()

  expect(wrapper.classes()).toContain('config-preview--closed')
  wrapper.unmount()

  const again = mount(TwinConfigPreview, {
    props,
    global: { stubs: { TwinRuntimePreview: true } },
  })
  expect(again.classes()).toContain('config-preview--closed')
  again.unmount()
})

/** 验证关闭预览或切换整屏运行后清除上次点击验证结果。 */
it.each(['关闭', '整屏运行'])(
  '%s 后不保留上一次点击验证的结果',
  async (action) => {
    const wrapper = mount(TwinConfigPreview, {
      props: {
        node: null,
        config,
        selection: { kind: 'parts', id: 'pump' },
        animation: null,
        testMode: 'live',
        bindings: [],
        readBinding: () => () => ({ state: 'pending' }),
      },
      global: { stubs: { TwinRuntimePreview: true } },
    })
    await flushPromises()
    wrapper.vm.showPartMode('click')
    await flushPromises()
    wrapper
      .findComponent(TwinScene)
      .vm.$emit('previewResult', '上一次点击的结果')
    if (action === '关闭')
      await wrapper.get('[aria-label="关闭配置预览"]').trigger('click')
    else
      wrapper
        .findComponent(DtSegmented)
        .vm.$emit('update:modelValue', 'runtime')
    await flushPromises()
    wrapper.vm.showPartMode('click')
    await flushPromises()

    expect(wrapper.findComponent(TwinPreviewControls).props('result')).toBe('')
    expect(wrapper.findComponent(TwinScene).props('previewAction')).toBeNull()
    wrapper.unmount()
  },
)

/** 验证切换预览模式时取消尚未结束的弹窗视角编辑命令。 */
it.each(['model', 'click'])(
  '切换到 %s 预览时取消旧的弹窗视角编辑命令',
  async (mode) => {
    const wrapper = mount(TwinConfigPreview, {
      props: {
        node: null,
        config,
        selection: { kind: 'parts', id: 'pump' },
        animation: null,
        testMode: 'live',
        bindings: [],
        readBinding: () => () => ({ state: 'pending' }),
      },
    })
    await flushPromises()
    wrapper.vm.editPartDetailView('pump')
    await flushPromises()
    wrapper
      .findComponent(TwinScene)
      .vm.$emit('previewResult', '正在编辑弹窗视角')
    if (mode === 'click') wrapper.vm.showPartMode('click')
    else
      wrapper
        .findComponent(TwinPreviewControls)
        .vm.$emit('update:partMode', mode)
    await flushPromises()

    expect(wrapper.findComponent(TwinScene).props('previewAction')).toBeNull()
    expect(wrapper.findComponent(TwinPreviewControls).props('result')).toBe('')
    wrapper.unmount()
  },
)

/** 验证重复聚焦同类型配置时保留当前正在编辑的详情弹窗。 */
it('再次聚焦同一类配置不会关闭正在编辑的弹窗', async () => {
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'parts', id: 'pump' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  wrapper.vm.editPartDetailView('pump')
  await flushPromises()
  const scene = wrapper.findComponent(TwinScene)
  wrapper.vm.showPartMode('detail')
  await flushPromises()

  expect(wrapper.findComponent(TwinScene).element).toBe(scene.element)
  expect(wrapper.findComponent(TwinScene).props('previewAction')).toMatchObject(
    { kind: 'detail-edit' },
  )
  wrapper.unmount()
})

/** 验证独立视角编辑期间保持弹窗宿主并在关闭后清除请求。 */
it('直接打开独立视角编辑，应用和恢复时保持弹窗宿主，关闭后清除请求', async () => {
  const config = normalizeTwinConfig({
    parts: [
      { id: 'pump', nodes: ['pump'] },
      { id: 'child', parentId: 'pump' },
    ],
  })
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'parts', id: 'pump' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  wrapper.vm.editPartDetailView('pump')
  await flushPromises()
  const scene = wrapper.findComponent(TwinScene)
  expect(scene.props('previewAction')).toMatchObject({
    partId: 'pump',
    kind: 'detail-edit',
  })
  const change: { partId: string; view: TwinFocusView } = {
    partId: 'child',
    view: { position: [11, 2, 3], target: [10, 0, 0], fov: 50 },
  }
  scene.vm.$emit('partDetailView', change)
  expect(wrapper.emitted('partDetailView')?.at(-1)).toEqual([change])
  for (const view of [change.view, null]) {
    await wrapper.setProps({
      config: normalizeTwinConfig({
        ...config,
        parts: config.parts.map((part) => ({
          ...part,
          detail: { ...part.detail, view },
        })),
      }),
    })
    expect(wrapper.findComponent({ name: 'PreviewScene' }).element).toBe(
      scene.element,
    )
  }
  scene.vm.$emit('partDetailClose')
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toBeNull()
  wrapper.unmount()
})

/** 验证忽略不存在部件的编辑请求并在切换选中对象时清除编辑态。 */
it('旧部件的编辑请求不打开当前部件，切换对象清除编辑请求', async () => {
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'parts', id: 'pump' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  wrapper.vm.editPartDetailView('missing')
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toBeNull()
  wrapper.vm.editPartDetailView('pump')
  await flushPromises()
  await wrapper.setProps({ selection: { kind: 'cameras', id: 'view' } })
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toBeNull()
  wrapper.unmount()
})

/** 验证切换模拟数据与部件预览内容时复用已有场景实例。 */
it('切换模拟数据与部件预览内容时复用已挂载的场景', async () => {
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'parts', id: 'pump' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  const scene = wrapper.findComponent({ name: 'PreviewScene' })
  const preview: unknown = scene.props('preview')

  wrapper.findComponent(TwinPreviewData).vm.$emit('update:enabled', true)
  await flushPromises()
  const simulated = wrapper.findComponent({ name: 'PreviewScene' })
  expect(simulated.element).toBe(scene.element)
  expect(simulated.props('preview')).toEqual(preview)

  wrapper
    .findComponent(TwinPreviewControls)
    .vm.$emit('update:partMode', 'click')
  await flushPromises()
  const click = wrapper.findComponent({ name: 'PreviewScene' })
  expect(click.element).toBe(scene.element)
  expect(click.props('preview')).not.toEqual(preview)
  expect(click.props('previewNodes')).toBeUndefined()
  wrapper.unmount()
})

/** 验证详情预览使用独立视角并在恢复默认时重新取景。 */
it('详情预览读取自己的视角，恢复默认时重新取景', async () => {
  const view = { position: [11, 2, 3], target: [10, 0, 0], fov: 50 }
  const config = normalizeTwinConfig({
    parts: [{ id: 'pump', nodes: ['pump'], detail: { view } }],
  })
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'parts', id: 'pump' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  wrapper
    .findComponent(TwinPreviewControls)
    .vm.$emit('update:partMode', 'detail')
  await flushPromises()
  const scene = wrapper.findComponent({ name: 'PreviewScene' })
  expect(scene.props('focusView')).toEqual(view)
  const preview: unknown = scene.props('preview')
  await wrapper.setProps({
    config: normalizeTwinConfig({
      ...config,
      parts: config.parts.map((part) => ({
        ...part,
        detail: { ...part.detail, view: null },
      })),
    }),
  })
  const resetScene = wrapper.findComponent({ name: 'PreviewScene' })
  expect(resetScene.props('focusView')).toBeNull()
  expect(resetScene.props('preview')).not.toEqual(preview)
  expect(resetScene.element).toBe(scene.element)
  wrapper.unmount()
})
/** 验证预览跟随部件、视点与临时动画模式更新并支持重新打开。 */
it('默认跟随配置，改变部件与视点后更新预览，关闭后选中对象再次打开', async () => {
  const dashboard = {
    themeJson: { __base: 'cockpit-glass' },
    chromeJson: { card: { borderStyle: 'glass' } },
  }
  const wrapper = mount(TwinConfigPreview, {
    props: {
      dashboard,
      node: null,
      config,
      selection: { kind: 'parts', id: 'pump' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
    global: { stubs: { TwinRuntimePreview: true } },
  })
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewNodes'),
  ).toEqual(['pump-mesh'])
  await wrapper.get('[aria-label="放大配置预览"]').trigger('click')
  expect(wrapper.classes()).toContain('config-preview--wide')
  await wrapper.setProps({ selection: { kind: 'cameras', id: 'view' } })
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('focusView'),
  ).toEqual({ position: [1, 2, 3], target: [0, 0, 0], fov: 45 })
  await wrapper.get('[aria-label="关闭配置预览"]').trigger('click')
  expect(wrapper.find('[data-test="scene"]').exists()).toBe(false)
  await wrapper.get('button').trigger('click')
  await flushPromises()
  wrapper.findComponent(DtSegmented).vm.$emit('update:modelValue', 'runtime')
  await flushPromises()
  expect(
    wrapper.getComponent({ name: 'TwinRuntimePreview' }).props('dashboard'),
  ).toEqual(dashboard)
  await wrapper.setProps({
    animation: {
      name: 'spin',
      nodes: ['pump-mesh'],
      duration: 1,
      ambiguous: false,
    },
    testMode: 'play',
  })
  await flushPromises()
  expect(wrapper.text()).toContain('动画预览 · spin')
  expect(wrapper.text()).toContain('临时试播')
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('config'),
  ).toMatchObject({ model: { animations: { controls: [{ mode: 'always' }] } } })
  await wrapper.setProps({ testMode: 'pause' })
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('config'),
  ).toMatchObject({
    model: { animations: { controls: [{ missing: 'pause' }] } },
  })
  await wrapper.setProps({ testMode: 'reset' })
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('config'),
  ).toMatchObject({
    model: { animations: { controls: [{ missing: 'reset' }] } },
  })
  await wrapper.setProps({
    testMode: 'live',
    animation: null,
    selection: { kind: 'model' },
  })
  expect(wrapper.text()).toContain('场景配置预览')
  wrapper.unmount()
})

/** 验证详情卡片与模拟字段保持同步且切换对象时清除模拟覆盖。 */
it('详情卡片和模拟字段同步，切换对象清除模拟覆盖', async () => {
  const config = normalizeTwinConfig({
    parts: [
      {
        id: 'p',
        name: '泵',
        nodes: ['pump'],
        detail: { title: '泵详情', fields: [{ key: 't', label: '温度' }] },
      },
      { id: 'q', nodes: ['other'] },
    ],
  })
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'parts', id: 'p' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  wrapper
    .findComponent(TwinPreviewControls)
    .vm.$emit('update:partMode', 'detail')
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PanelPreview' }).props('panel'),
  ).toMatchObject({ id: 'p', fields: [{ key: 't' }] })
  expect(wrapper.text()).toContain('泵详情')
  wrapper.findComponent(TwinPreviewData).vm.$emit('update:enabled', true)
  wrapper
    .findComponent(TwinPreviewData)
    .vm.$emit('write', { key: 'partFields:p::t', value: 42 })
  await flushPromises()
  expect(wrapper.text()).toContain('模拟数据预览')
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('values'),
  ).toMatchObject({ partFields: { 'p::t': { value: 42 } } })
  expect(
    wrapper.findComponent({ name: 'PanelPreview' }).props('values'),
  ).toEqual({ 'p::t': { value: 42 } })
  wrapper.findComponent(TwinPreviewControls).vm.$emit('action', 'detail')
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toMatchObject({ partId: 'p', kind: 'detail' })
  await wrapper.setProps({ selection: { kind: 'parts', id: 'q' } })
  expect(wrapper.findComponent(TwinPreviewData).props('enabled')).toBe(false)
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toBeNull()
  expect(config.parts[0]?.detail.fields[0]?.staticText).toBe('')
  wrapper.unmount()
})
/** 验证单段漫游按选中段预览并仅向预览场景下发控制命令。 */
it('单段漫游使用选中段，右侧预览命令只交给预览场景', async () => {
  const config = normalizeTwinConfig({
    cameras: [
      { id: 'a', position: [10, 0, 0] },
      { id: 'b', position: [0, 10, 0] },
      { id: 'c', position: [0, 0, 10] },
    ],
    roamTour: { items: ['a', 'b', 'c'], loop: true },
  })
  const wrapper = mount(TwinConfigPreview, {
    props: {
      node: null,
      config,
      selection: { kind: 'roam' },
      animation: null,
      testMode: 'live',
      bindings: [],
      readBinding: () => () => ({ state: 'pending' }),
    },
  })
  await flushPromises()
  wrapper
    .findComponent(TwinPreviewControls)
    .vm.$emit('update:segmentKey', 'b:c')
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('config'),
  ).toMatchObject({
    roamTour: {
      items: ['b', 'c'],
      loop: false,
      enabled: true,
      autoplay: false,
    },
  })
  wrapper.vm.playRoam()
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toMatchObject({ kind: 'roam-play' })
  wrapper
    .findComponent(TwinScene)
    .vm.$emit('roamProgress', { segmentIndex: 0, percent: 50, playing: true })
  await flushPromises()
  expect(wrapper.text()).toContain('50%')
  expect(wrapper.emitted('roamPlaying')?.at(-1)).toEqual([true])
  wrapper.vm.showPartMode('click')
  wrapper.vm.stopRoam()
  await flushPromises()
  expect(
    wrapper.findComponent({ name: 'PreviewScene' }).props('previewAction'),
  ).toMatchObject({ kind: 'roam-stop' })
  wrapper.unmount()
})
