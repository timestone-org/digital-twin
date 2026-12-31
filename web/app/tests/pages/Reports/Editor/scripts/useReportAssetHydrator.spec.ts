// @vitest-environment happy-dom
/** @fileoverview 编辑器内嵌图片鉴权加载、缓存复用与资源释放测试。 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/api/reports'
import { useReportAssetHydrator } from '@/pages/Reports/Editor/scripts/useReportAssetHydrator'

const ASSET_KEY = '00000000-0000-4000-8000-000000000001.png' // 测试用图片资源键
const ASSET_URL = `/api/v1/platform/report-assets/${ASSET_KEY}` // 测试用图片访问路径

afterEach(() => vi.restoreAllMocks())

/** useReportAssetHydrator 测试集。 */
describe('useReportAssetHydrator', () => {
  /** 验证受保护图片地址替换为本地地址、缓存复用及卸载释放。 */
  it('把受保护的报告图片 URL 替换为鉴权 Blob URL，并在卸载时统一 revoke', async () => {
    const createSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:report-img-1')
    const revokeSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {})
    const downloadSpy = vi
      .spyOn(api, 'downloadReportAsset')
      .mockResolvedValue(new Blob(['png'], { type: 'image/png' }))

    const holder: {
      current: ReturnType<typeof useReportAssetHydrator> | null
    } = { current: null }
    const Host = defineComponent({
      /** 挂载图片容器并启动资源回填器。 */
      setup() {
        const box = ref<HTMLElement | null>(null)
        holder.current = useReportAssetHydrator(box)
        return { box }
      },
      template: `<div ref="box"><img src="${ASSET_URL}" /></div>`,
    })
    const wrapper = mount(Host)
    holder.current?.start()
    await flushPromises()

    expect(downloadSpy).toHaveBeenCalledTimes(1)
    expect(downloadSpy).toHaveBeenCalledWith(ASSET_KEY, expect.any(AbortSignal))
    expect(wrapper.get('img').attributes('src')).toBe('blob:report-img-1')

    createSpy.mockReturnValueOnce('blob:report-img-2')
    expect(holder.current?.cacheFile(ASSET_URL, new Blob(['png2']))).toBe(
      'blob:report-img-2',
    )
    expect(revokeSpy).toHaveBeenCalledWith('blob:report-img-1')

    const secondImg = document.createElement('img')
    secondImg.setAttribute('src', ASSET_URL)
    wrapper.get('div').element.appendChild(secondImg)
    holder.current?.scan()
    await flushPromises()
    expect(downloadSpy).toHaveBeenCalledTimes(1)
    expect(secondImg.getAttribute('src')).toBe('blob:report-img-2')

    wrapper.unmount()
    expect(revokeSpy).toHaveBeenCalledWith('blob:report-img-2')
  })
})
