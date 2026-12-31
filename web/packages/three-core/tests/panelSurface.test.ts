/** @fileoverview 验证原生信息牌牌面的尺寸同步、投影更新、深度代理配置与资源释放。 */
import * as THREE from 'three'
import { afterEach, expect, it, vi } from 'vitest'

import { nativeSurface } from '../src/testing/nativePanelFixture'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** 验证原生牌面保留 DOM 元素且深度代理不创建纹理也不写入深度。 */
it('保持原生 DOM，不创建卡片纹理，代理只参与深度合成', () => {
  const { surface, card } = nativeSurface()
  expect(surface.element.children[0]).toBe(card)
  expect(surface.proxy.material.map).toBeNull()
  expect(surface.proxy.material.depthTest).toBe(true)
  expect(surface.proxy.material.depthWrite).toBe(false)
  expect(surface.proxy.material.blending).toBe(THREE.NoBlending)
  expect(surface.proxy.material.opacity).toBe(0)
  expect(surface.element.style.opacity).toBe('')
  surface.dispose()
})

/** 验证牌面尺寸未变时跳过重复布局读取。 */
it('尺寸不变时不重复读取布局，阴影范围被纳入投影', () => {
  const { surface, card } = nativeSurface()
  const width = vi.spyOn(card, 'offsetWidth', 'get')
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(true)
  const reads = width.mock.calls.length
  expect(surface.clipPolygon.getAttribute('points')).not.toBe('')
  surface.sync(new THREE.Matrix4(), 200, 100)
  expect(width).toHaveBeenCalledTimes(reads)
  surface.dispose()
})

/** 验证未挂载或视锥外牌面不参与合成并在恢复可见后重新参与。 */
it('未挂载与视锥外的牌不参与合成，移回后恢复', () => {
  const { surface } = nativeSurface()
  surface.element.remove()
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(false)
  document.body.append(surface.element)
  surface.position.x = 20
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(false)
  expect(surface.element.style.visibility).toBe('hidden')
  surface.position.x = 0
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(true)
  expect(surface.element.style.visibility).toBe('')
  surface.dispose()
})

/** 验证重复释放牌面安全且仅释放一次代理资源与尺寸监听器。 */
it('卸载释放代理资源与 ResizeObserver，重复释放安全', () => {
  const disconnect = vi.spyOn(ResizeObserver.prototype, 'disconnect')
  const { surface } = nativeSurface()
  const geometry = vi.spyOn(surface.proxy.geometry, 'dispose')
  const material = vi.spyOn(surface.proxy.material, 'dispose')
  surface.dispose()
  surface.dispose()
  expect(disconnect).toHaveBeenCalledOnce()
  expect(geometry).toHaveBeenCalledOnce()
  expect(material).toHaveBeenCalledOnce()
  expect(surface.element.isConnected).toBe(false)
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(false)
})

/** 验证元素尺寸变化通知触发投影深度范围更新。 */
it('尺寸变化通知会更新深度范围', () => {
  /** 触发模拟尺寸变化回调。 */
  let resize = () => {}
  vi.stubGlobal(
    'ResizeObserver',
    class implements ResizeObserver {
      /**
       * 创建模拟尺寸监听器并记录回调触发器。
       * @param callback 尺寸变化时执行的回调函数
       */
      constructor(callback: ResizeObserverCallback) {
        resize = () => callback([], this)
      }
      /** 开始监听目标元素尺寸。 */
      observe(): void {}
      /** 取消监听目标元素尺寸。 */
      unobserve(): void {}
      /** 断开全部尺寸监听。 */
      disconnect(): void {}
    },
  )
  const { surface, card } = nativeSurface()
  surface.sync(new THREE.Matrix4(), 200, 100)
  const previous = surface.clipPolygon.getAttribute('points')
  vi.spyOn(card, 'offsetWidth', 'get').mockReturnValue(400)
  resize()
  surface.sync(new THREE.Matrix4(), 200, 100)
  expect(surface.clipPolygon.getAttribute('points')).not.toBe(previous)
  surface.dispose()
})

/** 验证动态内容溢出宽度在失效重算后被纳入牌面投影范围。 */
it('动态文字的溢出宽度也纳入原生卡片覆盖范围', () => {
  const { surface, card } = nativeSurface()
  surface.sync(new THREE.Matrix4(), 200, 100)
  const previous = surface.clipPolygon.getAttribute('points')
  vi.spyOn(card, 'scrollWidth', 'get').mockReturnValue(350)
  surface.invalidateBounds()
  surface.sync(new THREE.Matrix4(), 200, 100)
  expect(surface.clipPolygon.getAttribute('points')).not.toBe(previous)
  surface.dispose()
})

/** 验证牌面在布局尺寸就绪前跳过同步，并在无 CSS 平移时正常同步。 */
it('等待布局就绪，并支持没有 CSS 平移的卡片', () => {
  const { surface, card } = nativeSurface()
  card.style.transform = 'none'
  const width = vi.spyOn(card, 'offsetWidth', 'get').mockReturnValue(0)
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(false)
  width.mockReturnValue(200)
  expect(surface.sync(new THREE.Matrix4(), 200, 100)).toBe(true)
  surface.dispose()
})
