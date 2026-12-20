/** @fileoverview 房间深链、权限和工作台操作的路由契约。 */
import { createPinia, setActivePinia } from 'pinia'
import {
  enableAutoUnmount,
  flushPromises,
  mount,
  RouterLinkStub,
} from '@vue/test-utils'
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { DtSegmented } from '@dt/ui'
import Studio from '@/pages/Hvac/PredictionStudio/index.vue'
import Create from '@/pages/Hvac/PredictionStudio/components/WorkflowCreateDialog.vue'
import Workflows from '@/pages/Hvac/PredictionStudio/components/RoomWorkflows.vue'
import RoomTrainingPanel from '@/pages/Hvac/PredictionStudio/components/RoomTrainingPanel.vue'
import RoomSidebar from '@/pages/Hvac/Models/components/RoomSidebar.vue'
import { listAcModels } from '@/api/hvac'
import { listCatalogRooms } from '@/features/hvac/locationCatalog'
import { useAuthStore } from '@/stores/auth'
import { room, service, clickButton } from '@/testing/hvacStudioFixtures'
const push = vi.fn()
const replace = vi.fn()
let query: Record<string, string> = {}
vi.mock('vue-router', () => ({
  useRoute: () => ({ query }),
  useRouter: () => ({ push, replace }),
  RouterLink: { template: '<a><slot/></a>' },
}))
vi.mock('@/api/hvac')
vi.mock('@/features/hvac/locationCatalog')
enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.resetAllMocks()
  query = {}
  setActivePinia(createPinia())
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(true)
  vi.mocked(listCatalogRooms).mockResolvedValue([
    room,
    { ...room, id: 'empty', name: '历史档案间', ac_unit_count: 0 },
  ])
  vi.mocked(listAcModels).mockResolvedValue([
    service,
    { ...service, id: 'stop', prediction_mode: 'shutdown' },
  ])
})
/** 挂载预测工作室主页面组件。 */
const open = () =>
  mount(Studio, {
    global: {
      stubs: {
        AppShell: { template: '<main><slot/></main>' },
        WorkflowCreateDialog: true,
        RoomWorkflows: true,
        RoomTrainingPanel: true,
        RouterLink: RouterLinkStub,
      },
    },
  })
/** 验证按路由查询参数选中房间并在视图切换时保留筛选状态。 */
it('按地址选择房间并保留筛选状态，可进入模型评估和空间配置', async () => {
  query = { room: 'empty', view: 'assessment' }
  const wrapper = open()
  await flushPromises()
  expect(wrapper.text()).toContain('历史档案间')
  expect(wrapper.text()).toContain('分配空调')
  expect(wrapper.findComponent(RoomTrainingPanel).exists()).toBe(true)
  wrapper.getComponent(RoomTrainingPanel).vm.$emit('go-workflows')
  expect(replace).toHaveBeenCalledWith({
    query: { room: 'empty', view: 'workflows' },
  })
  wrapper.getComponent(RoomSidebar).vm.$emit('select', room.id)
  expect(replace).toHaveBeenCalledWith({
    query: { room: room.id, view: 'assessment' },
  })
  wrapper.getComponent(DtSegmented).vm.$emit('update:modelValue', 'service')
  expect(replace).toHaveBeenCalledWith({
    query: { room: 'empty', view: 'service' },
  })
})
/** 验证快速创建与版本采用后的目标页面跳转行为。 */
it('快速创建成功进入画布或训练记录，采用版本则进入对应点位配置', async () => {
  const wrapper = open()
  await flushPromises()
  await clickButton(wrapper, '创建工作流')
  wrapper.getComponent(Create).vm.$emit('close')
  await flushPromises()
  expect(wrapper.findComponent(Create).exists()).toBe(false)
  await clickButton(wrapper, '创建工作流')
  wrapper.getComponent(Create).vm.$emit('created', 'p')
  await flushPromises()
  expect(push).toHaveBeenCalledWith('/modeling/pipelines/p')
  await clickButton(wrapper, '创建工作流')
  wrapper.getComponent(Create).vm.$emit('trained', 'p')
  expect(replace).toHaveBeenCalledWith({
    query: expect.objectContaining({ view: 'workflows' }),
  })
  wrapper.getComponent(Workflows).vm.$emit('applied', 'm')
  expect(push).toHaveBeenCalledWith({
    path: '/hvac/models/m',
    query: { from: 'studio', tab: 'publication' },
  })
})
/** 验证房间与模型加载错误可分别重试且无房间时提供空间配置入口。 */
it('房间、模型读取错误分别可恢复，并为无房间提供空间配置入口', async () => {
  vi.mocked(listCatalogRooms).mockRejectedValueOnce(new Error('offline'))
  vi.mocked(listAcModels).mockRejectedValueOnce(new Error('offline'))
  vi.mocked(listCatalogRooms).mockResolvedValueOnce([])
  const wrapper = open()
  await flushPromises()
  await clickButton(wrapper, '重新加载')
  await clickButton(wrapper, '重新加载')
  expect(wrapper.text()).toContain('暂无可用房间')
  expect(wrapper.getComponent(RouterLinkStub).props('to')).toBe('/hvac/spaces')
})
/** 验证已发布配置的开机与关机试算入口深链至对应页签。 */
it('发布配置的开机和关机试算分别深链到正确入口', async () => {
  query = { view: 'service' }
  const wrapper = open()
  await flushPromises()
  const links = wrapper
    .findAllComponents(RouterLinkStub)
    .map((item) => item.props('to'))
  expect(links).toContainEqual({
    path: '/hvac/models/' + service.id,
    query: { from: 'studio', tab: 'recommend' },
  })
  expect(links).toContainEqual({
    path: '/hvac/models/stop',
    query: { from: 'studio', tab: 'shutdown-loss' },
  })
  expect(links).toContainEqual({
    path: '/hvac/models/stop',
    query: { from: 'studio', tab: 'workflow' },
  })
})
/** 验证仅空调查看权限账号保留房间入口并提示空配置权限说明。 */
it('仅空调查看权限的账号保留房间入口，空配置显示权限说明', async () => {
  vi.spyOn(useAuthStore(), 'can').mockReturnValue(false)
  vi.mocked(listAcModels).mockResolvedValue([])
  const wrapper = open()
  await flushPromises()
  expect(wrapper.text()).toContain('模型评估')
  expect(wrapper.findComponent(Workflows).exists()).toBe(false)
  query = { room: room.id, view: 'service' }
  const empty = open()
  await flushPromises()
  expect(empty.text()).toContain('拥有预测管理和模型发布权限')
})
