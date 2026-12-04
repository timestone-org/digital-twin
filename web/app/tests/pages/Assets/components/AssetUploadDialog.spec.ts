/** @fileoverview 素材上传窗口的选取、预检和入队契约。 */
import { DtFilePicker, useConfirm } from '@dt/ui'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { nextTick } from 'vue'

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

it('显示服务端的类型与上限，保留每个不合格文件并只提交可上传的文件', async () => {
  const wrapper = render()
  const choice = wrapper.getComponent(DtFilePicker)
  expect(
    wrapper.get('input[type="file"]').attributes('accept')?.split(','),
  ).toEqual(
    expect.arrayContaining([
      '.glb',
      '.gltf',
      '.bin',
      '.glbin',
      '.glbuf',
      '.png',
      'model/gltf-binary',
    ]),
  )
  expect(wrapper.text()).toContain('单个文件最大 8 B')

  const usable = new File(['glTF'], '模型.glb', { type: 'model/gltf-binary' })
  choice.vm.$emit('select', [
    usable,
    new File([], '空文件.glb'),
    new File(['0123456789'], '超限.glb'),
    new File(['text'], '文本.txt', { type: 'text/plain' }),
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
  expect(wrapper.text()).toContain('文本.txt')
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
  expect(wrapper.text()).toContain('文件格式无法识别或不受支持')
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
