/** @fileoverview 层级图组合式状态的真实组件生命周期夹具。 */
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { required } from '../pages/Tools/Hierarchy/scripts/required'
import { SAMPLE } from '../pages/Tools/Hierarchy/scripts/sample'
import type { HierarchyProject } from '@dt/contracts'
/**
 * 在真实组件生命周期中挂载并暴露组合式状态。
 * @param factory 待测试的组合式工厂函数
 */
export function harness<T>(factory: () => T) {
  let state: T | undefined
  const wrapper = mount(
    defineComponent({
      /** 初始化待测组合式状态并渲染空占位节点。 */
      setup() {
        state = factory()
        return () => h('div')
      },
    }),
  )
  return { state: required(state), wrapper }
}
/**
 * 构造层级图项目测试夹具。
 * @param id 项目 ID
 * @param revision 项目版本号
 */
export function project(id = 'project-1', revision = 1): HierarchyProject {
  return {
    id,
    revision,
    title: SAMPLE.title,
    node_count: 33,
    updated_at: '2026-10-19T00:00:00.000Z',
    document: structuredClone(SAMPLE),
  }
}
/** 创建可由外部手动决议或拒绝的延迟 Promise。 */
export function deferred<T>() {
  /** 占位决议函数，构造后立即被真实 resolve 覆盖。 */
  let resolve: (value: T) => void = () => {
    throw new Error('未初始化')
  }
  /** 占位拒绝函数，构造后立即被真实 reject 覆盖。 */
  let reject: (error: Error) => void = () => {
    throw new Error('未初始化')
  }
  const promise = new Promise<T>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
