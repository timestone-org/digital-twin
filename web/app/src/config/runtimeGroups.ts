/** @fileoverview 参数分组和各模块读权限。 */
import {
  PERMISSION_CODES as codes,
  type RuntimeParamSection,
} from '@dt/contracts'
import { AI_ENABLED } from './app'

interface Group {
  section: RuntimeParamSection
  label: string
  permission: string
  intro: string
}
const groups: readonly Group[] = [
  {
    section: 'knowledge',
    label: '知识库',
    permission: codes.knowledgeManage,
    intro:
      '保存后需重启 AI 服务和摄取 worker。维数必须匹配已建表和分配模型，已有文档不会自动重嵌。',
  },
  {
    section: 'assistant',
    label: 'AI 助手',
    permission: codes.assistantManage,
    intro: '重启 AI 服务后生效。模型目录中的显式分配优先于环境默认模型。',
  },
  {
    section: 'collect',
    label: '采集',
    permission: codes.collectView,
    intro: '采集器收到新计划后应用。连接参数在下次重连时生效。',
  },
  {
    section: 'archive',
    label: '历史归档',
    permission: codes.collectView,
    intro: '更新随采集计划下发。降低容量可能丢失尚未写入的历史数据。',
  },
  {
    section: 'live',
    label: '实时推送',
    permission: codes.collectView,
    intro: '重启平台发布进程后生效，影响采集页面的实时读数。',
  },
  {
    section: 'opcua',
    label: 'OPC UA 推送',
    permission: codes.opcuaView,
    intro: '下一次推送生效。只调整节点变化的推送频率和批量，设备连接不受影响。',
  },
  {
    section: 'dashboard',
    label: '大屏',
    permission: codes.dashboardView,
    intro: '发布进程按新参数合并数据并更新订阅。',
  },
  {
    section: 'dataset',
    label: '台账',
    permission: codes.datasetView,
    intro: '采集和清理循环在下一周期读取参数。',
  },
  {
    section: 'report',
    label: '报告',
    permission: codes.reportView,
    intro: '调度器每分钟检查一次。各模板仍使用自己的定时规则。',
  },
  {
    section: 'modeling',
    label: '分析建模',
    permission: codes.modelingView,
    intro: '重启平台 worker 后生效。训练算法参数在工作流节点中设置。',
  },
  {
    section: 'hvac',
    label: '空调预测',
    permission: codes.acView,
    intro: '重启平台 worker 后生效。适用于事件提取、训练与预测发布。',
  },
]
export const runtimeGroups = groups.filter(
  (group) => AI_ENABLED || !['knowledge', 'assistant'].includes(group.section),
)
export const runtimePermissions = [
  ...new Set(runtimeGroups.map((group) => group.permission)),
]
