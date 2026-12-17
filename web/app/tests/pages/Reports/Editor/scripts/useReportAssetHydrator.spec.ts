// @vitest-environment happy-dom
/** @fileoverview 编辑器内嵌图片鉴权回填：带 Bearer 拉取 Blob URL、缓存复用与卸载释放。 */
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, ref } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as api from '@/api/reports'
import { useReportAssetHydrator } from '@/pages/Reports/Editor/scripts/useReportAssetHydrator'

const ASSET_KEY = '00000000-0000-4000-8000-000000000001.png'
const ASSET_URL = `/api/v1/platform/report-assets/${ASSET_KEY}`

afterEach(() => vi.restoreAllMocks())

describe('useReportAssetHydrator', () => {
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

    // cacheFile 替换旧 Blob URL 并释放旧句柄
    createSpy.mockReturnValueOnce('blob:report-img-2')
    expect(holder.current?.cacheFile(ASSET_URL, new Blob(['png2']))).toBe(
      'blob:report-img-2',
    )
    expect(revokeSpy).toHaveBeenCalledWith('blob:report-img-1')

    // 再次扫描同一键命中缓存不再发网络请求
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
