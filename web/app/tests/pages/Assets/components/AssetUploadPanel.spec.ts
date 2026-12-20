/** @fileoverview 上传队列面板测试用例，覆盖空态隐藏、进度展示、失败提示、取消与清空及状态区分。 */
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import type { UploadJob } from '@/features/assets/assetUploads'
import AssetUploadPanel from '@/pages/Assets/components/AssetUploadPanel.vue'

/**
 * 构造示例上传任务记录。
 * @param over 需要覆盖的任务字段
 */
function job(over: Partial<UploadJob> = {}): UploadJob {
  return {
    id: 'upload-1',
    name: 'a.glb',
    kind: 'model',
    sizeBytes: 2048,
    loaded: 0,
    status: 'waiting',
    error: '',
    ...over,
  }
}

/**
 * 挂载上传队列面板组件。
 * @param jobs 上传任务列表
 * @param finished 已完成任务数量
 */
function render(jobs: UploadJob[], finished = 0) {
  return mount(AssetUploadPanel, { props: { jobs, finished } })
}

/** 验证上传队列面板的展示与操作契约。 */
describe('上传队列面板', () => {
  /** 验证任务队列为空时面板不渲染内容。 */
  it('队列空时整块不出现，不留一条空壳', () => {
    expect(render([]).text()).toBe('')
  })

  /** 验证上传中展示已传总量并支持整体取消。 */
  it('在传时给出已传 / 总共，且能整体取消', async () => {
    const wrapper = render([
      job({ status: 'uploading', loaded: 1024, sizeBytes: 2048 }),
    ])

    expect(wrapper.text()).toContain('1 KB / 2 KB')
    const cancel = wrapper
      .findAll('button')
      .find((n) => n.text() === '取消未完成')
    await cancel?.trigger('click')
    expect(wrapper.emitted('cancel')).toHaveLength(1)
  })

  /** 验证失败任务保留在列表中并展示失败原因。 */
  it('失败那条留在列表里并说出原因', () => {
    const wrapper = render(
      [job({ status: 'failed', error: '三维模型最大 256 MB' })],
      1,
    )

    expect(wrapper.text()).toContain('三维模型最大 256 MB')
  })

  /** 验证全部任务完成后操作按钮切换为清空记录。 */
  it('全部结束之后取消换成清空', async () => {
    const wrapper = render([job({ status: 'done', loaded: 2048 })], 1)

    expect(wrapper.text()).toContain('已入库')
    const clear = wrapper.findAll('button').find((n) => n.text() === '清空记录')
    await clear?.trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
  })

  /** 验证零字节文件上传时进度百分比不出现 NaN。 */
  it('大小为 0 的文件不把百分比算成 NaN', () => {
    const wrapper = render([job({ status: 'uploading', sizeBytes: 0 })])

    expect(wrapper.html()).not.toContain('NaN')
  })

  /** 验证校验入库阶段显示不确定进度并禁用取消。 */
  it('校验入库使用未知进度，并暂时禁止取消', () => {
    const wrapper = render([job({ status: 'confirming', loaded: 2048 })])

    expect(wrapper.text()).toContain('校验并入库')
    expect(
      wrapper.get('[role="progressbar"]').attributes('aria-valuenow'),
    ).toBeUndefined()
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
  })

  /** 验证面板区分已入库待压缩与手动取消两种状态。 */
  it('区分已入库待压缩与手动取消', () => {
    const wrapper = render(
      [
        job({ status: 'done', pendingVariants: true }),
        job({ id: 'upload-2', status: 'cancelled' }),
      ],
      2,
    )

    expect(wrapper.text()).toContain('已入库 · 等待后台压缩')
    expect(wrapper.text()).toContain('已取消')
  })
})
