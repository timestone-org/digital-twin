/** @fileoverview 运行参数分组定义与对应权限集合。 */
import {
  PERMISSION_CODES as codes,
  type RuntimeParamSection,
} from '@dt/contracts'
import { AI_ENABLED } from './app'

/** 运行参数分组的展示信息与访问权限描述。 */
export interface RuntimeGroup {
  section: RuntimeParamSection
  label: string
  icon: string
  summary: string
  permission: string
  intro: string
}

const groups: readonly RuntimeGroup[] = [
  {
    section: 'knowledge',
    label: '知识库',
    icon: 'folder-open',
    summary: '摄取、解析与向量维数',
    permission: codes.knowledgeManage,
    intro:
      '保存后需重启 AI 服务和摄取 worker。维数必须匹配已建表和分配模型，已有文档不会自动重嵌。',
  },
  {
    section: 'assistant',
    label: 'AI 助手',
    icon: 'bot',
    summary: '默认模型与对话步数',
    permission: codes.assistantManage,
    intro: '重启 AI 服务后生效。模型目录中的显式分配优先于环境默认模型。',
  },
  {
    section: 'collect',
    label: '采集',
    icon: 'gauge',
    summary: '采集计划与设备连接',
    permission: codes.collectView,
    intro: '采集器收到新计划后应用。连接参数在下次重连时生效。',
  },
  {
    section: 'archive',
    label: '历史归档',
    icon: 'database',
    summary: '点位历史落库与容量',
    permission: codes.collectView,
    intro: '更新随采集计划下发。降低容量可能丢失尚未写入的历史数据。',
  },
  {
    section: 'live',
    label: '实时推送',
    icon: 'activity',
    summary: '采集页实时读数推送',
    permission: codes.collectView,
    intro: '重启平台发布进程后生效，影响采集页面的实时读数。',
  },
  {
    section: 'opcua',
    label: 'OPC UA 推送',
    icon: 'server',
    summary: '上位机节点变更推送',
    permission: codes.opcuaView,
    intro: '下一次推送生效。只调整节点变化的推送频率和批量，设备连接不受影响。',
  },
  {
    section: 'dashboard',
    label: '大屏',
    icon: 'layout-grid',
    summary: '大屏实时合并与对账',
    permission: codes.dashboardView,
    intro: '发布进程按新参数合并数据并更新订阅。',
  },
  {
    section: 'dataset',
    label: '台账',
    icon: 'table',
    summary: '周期聚合采集与清理',
    permission: codes.datasetView,
    intro: '采集和清理循环在下一周期读取参数。',
  },
  {
    section: 'report',
    label: '报告',
    icon: 'calendar',
    summary: '定时报告调度检查',
    permission: codes.reportView,
    intro: '调度器每分钟检查一次。各模板仍使用自己的定时规则。',
  },
  {
    section: 'modeling',
    label: '分析建模',
    icon: 'workflow',
    summary: '平台 worker 训练执行',
    permission: codes.modelingView,
    intro: '重启平台 worker 后生效。训练算法参数在工作流节点中设置。',
  },
  {
    section: 'hvac',
    label: '空调预测',
    icon: 'snowflake',
    summary: '事件提取、训练与发布',
    permission: codes.acView,
    intro: '重启平台 worker 后生效。适用于事件提取、训练与预测发布。',
  },
]

export const runtimeGroups: readonly RuntimeGroup[] = groups.filter(
  (group) => AI_ENABLED || !['knowledge', 'assistant'].includes(group.section),
)

export const runtimePermissions = [
  ...new Set(runtimeGroups.map((group) => group.permission)),
]
