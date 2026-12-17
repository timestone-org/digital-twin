/** @fileoverview 素材上传窗口的选取、预检和入队契约。 */
import { DtFilePicker, DtSegmented, useConfirm } from '@dt/ui'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { nextTick, toRaw } from 'vue'

import type { AssetKindSpec } from '@/api/assets'
import AssetUploadDialog from '@/pages/Assets/components/AssetUploadDialog.vue'

enableAutoUnmount(afterEach)

const SPEC: AssetKindSpec = {
  kind: 'model',
  label: '三维模型',
  contentTypes: [
    'model/gltf-binary',
    'model/gltf+json',
    'application/octet-stream',
  ],
  maxBytes: 8,
}

function render(spec: AssetKindSpec | null = SPEC) {
  return mount(AssetUploadDialog, {
    props: {
      modelValue: true,
      kindLabel: '三维模型',
      spec,
      jobs: [],
      finished: 0,
    },
    global: { stubs: { teleport: true } },
  })
}

function buttonNamed(wrapper: ReturnType<typeof render>, label: string) {
  const button = wrapper.findAll('button').find((item) => item.text() === label)
  if (button === undefined) throw new Error(`缺少按钮：${label}`)
  return button
}

it('显示服务端的类型与上限，保留每个不合格文件并只提交可上传的文件', async () => {
  const wrapper = render()
  const choice = wrapper.getComponent(DtFilePicker)
  expect(wrapper.text()).toContain('.glb、.gltf')
  expect(wrapper.text()).toContain('单个文件最大 8 B')

  const usable = new File(['glTF'], '模型.glb', { type: 'model/gltf-binary' })
  choice.vm.$emit('select', [
    usable,
    new File([], '空文件.glb'),
    new File(['0123456789'], '超限.glb'),
    new File(['text'], '文本.glb', { type: 'text/plain' }),
  ])
  await nextTick()

  expect(wrapper.text()).toContain('文件为空')
  expect(wrapper.text()).toContain('超过单个文件上限')
  expect(wrapper.text()).toContain('文件格式无法识别或不受支持')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '开始上传')
    ?.trigger('click')
  expect(wrapper.emitted('upload')).toEqual([[[usable]]])
  expect(wrapper.text()).toContain('文本.glb')
  expect(wrapper.text()).not.toContain('模型.glb')
})

it('按已允许扩展名补齐通用 MIME，拒绝显式不匹配的类型', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 1024 })
  const choice = wrapper.getComponent(DtFilePicker)
  const json = '{"asset":{"version":"2.0"}}'
  const file = new File([json], '模型.GLTF', {
    type: 'application/json',
    lastModified: 123,
  })
  choice.vm.$emit('select', [
    file,
    new File(['text'], '其他.gltf', { type: 'text/plain' }),
  ])
  await nextTick()

  await wrapper
    .findAll('button')
    .find((button) => button.text() === '开始上传')
    ?.trigger('click')
  await flushPromises()

  expect(wrapper.emitted('upload')).toEqual([
    [
      [
        expect.objectContaining({
          name: '模型.GLTF',
          type: 'model/gltf+json',
          size: json.length,
          lastModified: 123,
        }),
      ],
    ],
  ])
  expect(wrapper.text()).toContain('其他.gltf')
})

function folderFile(path: string, parts: BlobPart[]): File {
  const file = new File(parts, path.split('/').at(-1) ?? path)
  Object.defineProperty(file, 'webkitRelativePath', { value: path })
  return file
}

it('在缺件时不单独上传已选的任意文件名依赖，补齐后只上传 GLB', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 4096 })
  const choice = wrapper.getComponent(DtFilePicker)
  const model = new File(
    [
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [
          { byteLength: 3, uri: 'mesh.buffer' },
          { byteLength: 4, uri: 'second.dat' },
        ],
      }),
    ],
    '模型.gltf',
    { type: 'model/gltf+json' },
  )
  const mesh = new File([new Uint8Array(3)], 'mesh.buffer')
  choice.vm.$emit('select', [model, mesh])
  await nextTick()
  const start = wrapper
    .findAll('button')
    .find((item) => item.text() === '开始上传')
  await start?.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('upload')).toBeUndefined()
  expect(wrapper.text()).toContain('缺少资源：second.dat')

  const extra = new File([new Uint8Array(4)], 'second.dat')
  choice.vm.$emit('select', [extra])
  await nextTick()
  await start?.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('upload')).toEqual([
    [
      [
        expect.objectContaining({
          name: '模型.glb',
          type: 'model/gltf-binary',
        }),
      ],
    ],
  ])
  expect(choice.props('accept')).toBe('')
})

it('按模型路径识别看似独立 GLB 的缓冲文件，即使前面的引用缺件', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 4096 })
  const choice = wrapper.getComponent(DtFilePicker)
  const model = new File(
    [
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [
          { byteLength: 3, uri: 'missing.buffer' },
          { byteLength: 4, uri: 'raw.glb' },
        ],
      }),
    ],
    '模型.gltf',
    { type: 'model/gltf+json' },
  )
  const raw = new File([new Uint8Array(4)], 'raw.glb')
  choice.vm.$emit('select', [model, raw])
  await nextTick()
  const start = wrapper
    .findAll('button')
    .find((item) => item.text() === '开始上传')
  await start?.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('upload')).toBeUndefined()
  expect(wrapper.text()).toContain('缺少资源：missing.buffer')
  expect(wrapper.text()).toContain('raw.glb')

  choice.vm.$emit('select', [new File([new Uint8Array(3)], 'missing.buffer')])
  await nextTick()
  await start?.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('upload')).toEqual([
    [
      [
        expect.objectContaining({
          name: '模型.glb',
          type: 'model/gltf-binary',
        }),
      ],
    ],
  ])
})

it('部分模型成功后，重试剩余模型也不会单独上传旧依赖', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 4096 })
  const model = (name: string, uri: string) =>
    new File(
      [
        JSON.stringify({
          asset: { version: '2.0' },
          buffers: [{ byteLength: 4, uri }],
        }),
      ],
      name,
      { type: 'model/gltf+json' },
    )
  wrapper
    .getComponent(DtFilePicker)
    .vm.$emit('select', [
      model('完整.gltf', 'raw.glb'),
      model('缺件.gltf', 'missing.bin'),
      new File([new Uint8Array(4)], 'raw.glb'),
    ])
  await nextTick()
  const start = buttonNamed(wrapper, '开始上传')
  await start.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('upload')).toEqual([
    [[expect.objectContaining({ name: '完整.glb' })]],
  ])
  expect(wrapper.text()).toContain('缺少资源：missing.bin')

  await start.trigger('click')
  await flushPromises()
  expect(wrapper.emitted('upload')).toHaveLength(1)
})

it('分次选择的同名独立图片都保留并入队', async () => {
  const wrapper = render({
    kind: 'image',
    label: '图片',
    contentTypes: ['image/png'],
    maxBytes: 16,
  })
  const choice = wrapper.getComponent(DtFilePicker)
  const first = new File(['A'], '同名.png', { type: 'image/png' })
  const second = new File(['BC'], '同名.png', { type: 'image/png' })
  choice.vm.$emit('select', [first])
  choice.vm.$emit('select', [second])
  await nextTick()
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '开始上传')
    ?.trigger('click')
  await flushPromises()

  expect(wrapper.emitted('upload')).toEqual([[[first, second]]])
  expect(choice.props('accept')).toBe('.png,image/png')
})

it('重新选择同一文件夹时不沿用新目录中已删除的依赖', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 2048 })
  const directory = wrapper
    .findAllComponents(DtFilePicker)
    .find((picker) => picker.props('directory'))
  if (directory === undefined) throw new Error('缺少目录选择入口')
  const model = folderFile('泵房/模型.gltf', [
    JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ byteLength: 4, uri: '网格/旧缓冲.bin' }],
    }),
  ])
  const previous = folderFile('泵房/网格/旧缓冲.bin', [new Uint8Array(4)])
  directory.vm.$emit('select', [model, previous])
  directory.vm.$emit('select', [model])
  await nextTick()
  expect(wrapper.text()).not.toContain('旧缓冲.bin')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '开始上传')
    ?.trigger('click')
  await flushPromises()

  expect(wrapper.emitted('upload')).toBeUndefined()
  expect(wrapper.text()).toContain('缺少资源：泵房/网格/旧缓冲.bin')
})

it('仅在用户确认单独选择的大型自包含 glTF 后原样上传', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 64 * 1024 * 1024 })
  const bufferBytes = 24 * 1024 * 1024
  const large = new File(
    [
      `{"asset":{"version":"2.0"},"buffers":[{"byteLength":${bufferBytes},"uri":"data:application/octet-stream;base64,`,
      'AAAA'.repeat(bufferBytes / 3),
      '"}]}',
    ],
    '大型.gltf',
    { type: 'model/gltf+json' },
  )
  const choice = wrapper.getComponent(DtFilePicker)
  choice.vm.$emit('select', [large, new File(['extra'], 'sidecar.bin')])
  await nextTick()
  expect(wrapper.text()).not.toContain('按独立 glTF 上传')
  expect(buttonNamed(wrapper, '开始上传').attributes('disabled')).toBeDefined()

  await wrapper.get('button[aria-label="移除 sidecar.bin"]').trigger('click')
  expect(wrapper.emitted('upload')).toBeUndefined()
  const upload = buttonNamed(wrapper, '按独立 glTF 上传')
  await upload.trigger('click')
  const confirm = useConfirm()
  expect(confirm.pending.value?.message).toContain('不依赖外部缓冲文件或贴图')
  expect(wrapper.emitted('upload')).toBeUndefined()
  confirm.resolve(false)
  await flushPromises()
  expect(wrapper.emitted('upload')).toBeUndefined()
  await upload.trigger('click')
  confirm.resolve(true)
  await flushPromises()

  const uploads = wrapper.emitted<[File[]]>('upload')
  expect(uploads?.length).toBe(1)
  expect(uploads?.[0]?.[0].length).toBe(1)
  const uploaded = uploads?.[0]?.[0][0]
  expect(uploaded !== undefined && toRaw(uploaded) === large).toBe(true)
})

it('缺少本地缓冲时保留源模型，补选文件夹后只提交自包含 GLB', async () => {
  const wrapper = render({ ...SPEC, maxBytes: 2048 })
  const directory = wrapper
    .findAllComponents(DtFilePicker)
    .find((picker) => picker.props('label') === '选择模型文件夹')
  if (directory === undefined) throw new Error('缺少目录选择入口')
  expect(directory.props('directory')).toBe(true)
  const start = wrapper
    .findAll('button')
    .find((button) => button.text() === '开始上传')
  const scene = folderFile('泵房/模型.gltf', [
    JSON.stringify({
      asset: { version: '2.0' },
      buffers: [{ byteLength: 4, uri: '网格/buffer.bin' }],
    }),
  ])
  directory.vm.$emit('select', [scene])
  await nextTick()
  await start?.trigger('click')
  await flushPromises()
  expect(wrapper.text()).toContain('缺少资源')
  expect(wrapper.text()).toContain('网格/buffer.bin')
  expect(wrapper.emitted('upload')).toBeUndefined()

  const buffer = folderFile('泵房/网格/buffer.bin', [new Uint8Array(4)])
  directory.vm.$emit('select', [scene, buffer])
  await nextTick()
  expect(wrapper.text()).toContain('模型依赖')
  await start?.trigger('click')
  await flushPromises()

  expect(wrapper.emitted('upload')).toEqual([
    [
      [
        expect.objectContaining({
          name: '模型.glb',
          type: 'model/gltf-binary',
        }),
      ],
    ],
  ])
  expect(wrapper.text()).toContain('已打包 1 个 GLB')
  expect(wrapper.text()).not.toContain('缺少资源')
  expect(wrapper.text()).not.toContain('buffer.bin')
})

it('拖放经过相同预检，且可逐项移除文件', async () => {
  const wrapper = render()
  const file = new File(['x'], '说明.txt', { type: 'text/plain' })
  const zone = wrapper.get('.dt-asset-upload__drop')
  await zone.trigger('dragenter', { dataTransfer: { types: ['Files'] } })
  expect(zone.classes()).toContain('is-dragging')
  await zone.trigger('drop', { dataTransfer: { files: [file] } })
  expect(zone.classes()).not.toContain('is-dragging')
  expect(wrapper.text()).toContain('说明.txt')
  expect(wrapper.text()).toContain('请选择这些依赖对应的 .gltf 模型文件')
  await wrapper.get('button[aria-label="移除 说明.txt"]').trigger('click')
  expect(wrapper.text()).not.toContain('说明.txt')
  expect(wrapper.emitted('upload')).toBeUndefined()
})

it('目录缺失时说明原因并禁用上传', () => {
  const wrapper = render(null)
  expect(wrapper.text()).toContain('暂未获取此类型的上传要求')
  expect(wrapper.findComponent(DtFilePicker).exists()).toBe(false)
  expect(
    wrapper
      .findAll('button')
      .find((button) => button.text() === '开始上传')
      ?.attributes('disabled'),
  ).toBeDefined()
})

it('上传期间收起对话框不会取消队列', async () => {
  const wrapper = render()
  await wrapper.setProps({
    jobs: [
      {
        id: 'upload-1',
        name: '模型.glb',
        kind: 'model',
        sizeBytes: 8,
        loaded: 2,
        status: 'uploading',
        error: '',
      },
    ],
  })
  expect(wrapper.text()).toContain('正在上传')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '收起')
    ?.trigger('click')
  expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  expect(wrapper.emitted('cancel')).toBeUndefined()
})

it('关闭未提交的选择前先确认', async () => {
  const wrapper = render()
  const confirm = useConfirm()
  wrapper
    .getComponent(DtFilePicker)
    .vm.$emit('select', [new File(['x'], '模型.glb')])
  await nextTick()

  const close = wrapper
    .findAll('button')
    .find((button) => button.text() === '关闭')
  await close?.trigger('click')
  expect(confirm.pending.value?.title).toBe('清空待上传文件？')
  expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  confirm.resolve(true)
  await nextTick()
  expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
})

it('支持在上传弹窗内直接切换素材分类', async () => {
  const wrapper = mount(AssetUploadDialog, {
    props: {
      modelValue: true,
      kind: 'image',
      kindOptions: [
        { value: 'image', label: '图片' },
        { value: 'model', label: '三维模型' },
      ],
      kindLabel: '图片',
      spec: SPEC,
      jobs: [],
      finished: 0,
    },
    global: { stubs: { teleport: true } },
  })
  expect(
    wrapper.find('[data-test="asset-upload-kind-switcher"]').exists(),
  ).toBe(true)
  wrapper.getComponent(DtSegmented).vm.$emit('update:modelValue', 'model')
  await nextTick()
  expect(wrapper.emitted('select-kind')).toEqual([['model']])
})
