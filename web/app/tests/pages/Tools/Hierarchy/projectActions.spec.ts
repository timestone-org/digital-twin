/** @fileoverview 顶栏保存状态徽标、按钮层级与历史版本弹窗交互测试。 */
import type { HierarchyProject } from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { computed, markRaw, nextTick, ref, shallowRef } from 'vue'
import HierarchyProjectActions from '../../../../src/pages/Tools/Hierarchy/components/HierarchyProjectActions.vue'
import HierarchyHistory from '../../../../src/pages/Tools/Hierarchy/components/HierarchyHistory.vue'
import type { useHierarchySaving } from '../../../../src/pages/Tools/Hierarchy/scripts/useHierarchySaving'

afterEach(() => vi.restoreAllMocks())

/** 构造用于测试顶栏动作条的保存状态桩对象及脏态开关。 */
function savingStub(): {
  dirtyFlag: ReturnType<typeof ref<boolean>>
  saving: ReturnType<typeof useHierarchySaving>
} {
  const dirtyFlag = ref(false)
  const saving: ReturnType<typeof useHierarchySaving> = markRaw({
    savedProject: shallowRef<HierarchyProject | null>(null),
    projectId: computed(() => 'p-1'),
    revision: computed(() => 3),
    dirty: computed(() => dirtyFlag.value),
    saving: ref(false),
    error: ref(''),
    install: vi.fn(),
    flush: vi.fn(),
  })
  return { dirtyFlag, saving }
}

/** 验证顶栏按保存状态切换状态徽标并保持最多一个实心主按钮。 */
it('顶栏保存状态展示对应语义徽标并切换主按钮层级', async () => {
  const { dirtyFlag, saving } = savingStub()
  const wrapper = mount(HierarchyProjectActions, {
    props: {
      saving,
      status: '已保存',
      hasProject: true,
      canEdit: true,
      busy: false,
    },
    global: { stubs: { teleport: true } },
  })
  expect(wrapper.get('[role="status"]').text()).toContain('已保存')
  expect(wrapper.get('[aria-label="新建项目"]').classes()).toContain(
    'dt-btn--solid',
  )
  expect(wrapper.get('[aria-label="保存"]').classes()).toContain(
    'dt-btn--outline',
  )

  dirtyFlag.value = true
  await wrapper.setProps({ status: '等待保存' })
  await nextTick()
  expect(wrapper.get('[role="status"]').text()).toContain('等待保存')
  expect(wrapper.get('[aria-label="保存"]').classes()).toContain(
    'dt-btn--solid',
  )
  expect(wrapper.get('[aria-label="新建项目"]').classes()).toContain(
    'dt-btn--outline',
  )

  saving.saving.value = true
  await wrapper.setProps({ status: '正在保存' })
  await nextTick()
  expect(wrapper.get('[role="status"]').text()).toContain('正在保存')

  saving.saving.value = false
  saving.error.value = '冲突'
  await wrapper.setProps({ status: '保存失败，草稿仍保留' })
  await nextTick()
  expect(wrapper.get('[role="status"]').text()).toContain(
    '保存失败，草稿仍保留',
  )

  dirtyFlag.value = false
  saving.error.value = ''
  await wrapper.setProps({ status: '已保存', canEdit: false })
  await nextTick()
  expect(wrapper.get('[role="status"]').text()).toContain('只读模式')
  wrapper.unmount()
})

/** 验证项目由空切换为已打开时顶栏状态徽标同步显现。 */
it('项目加载完成后顶栏保存状态徽标正常显示', async () => {
  const { saving } = savingStub()
  const wrapper = mount(HierarchyProjectActions, {
    props: {
      saving,
      status: '已保存',
      hasProject: false,
      canEdit: true,
      busy: false,
    },
    global: { stubs: { teleport: true } },
  })
  expect(wrapper.find('[role="status"]').exists()).toBe(false)

  await wrapper.setProps({ hasProject: true })
  await nextTick()
  expect(wrapper.get('[role="status"]').text()).toContain('已保存')
  wrapper.unmount()
})

/** 验证历史版本弹窗标注当前版本并支持通过页脚关闭按钮关闭。 */
it('历史版本弹窗标注当前版本并通过页脚关闭按钮关闭', async () => {
  const wrapper = mount(HierarchyHistory, {
    props: {
      modelValue: true,
      versions: [
        { revision: 3, created_at: '2026-12-20T08:00:00.000Z' },
        { revision: 2, created_at: '2026-12-19T08:00:00.000Z' },
      ],
      currentRevision: 3,
      readonly: false,
    },
    global: { stubs: { teleport: true } },
  })
  expect(wrapper.text()).toContain('当前')
  expect(wrapper.text()).toContain('v3')
  const closeFooter = wrapper
    .findAll('button')
    .find((node) => node.text() === '关闭')
  expect(closeFooter).toBeDefined()
  await closeFooter?.trigger('click')
  expect(wrapper.emitted('update:modelValue')).toEqual([[false]])
  wrapper.unmount()
})
