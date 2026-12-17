/** @fileoverview 最新成功报告的独立展示节点。 */
import { defineModule } from '../../registry'

export default defineModule({
  type: 'report-view',
  displayName: '报告展示',
  category: '数据',
  icon: 'table',
  description:
    '报告展示节点按所选报告模板呈现最新一份成功生成的报告，适合报告弹窗或持续展示区域。实时监测指标应使用信息卡片，节点不会把尚未完成的任务当成报告。正文与图表来自生成时的文件和快照，支持适应宽度缩放、定时刷新与 Word 下载；未选模板时跨全部模板取最新成功报告。报告读取遵守登录与 report:view 权限，匿名公开屏不开放私有报告。',
  defaultSize: { width: 900, height: 640, minWidth: 320, minHeight: 200 },
  contentKeys: ['title', 'templateCode'],
  configSchema: [
    {
      key: 'title',
      label: '标题',
      type: 'string',
      default: '',
      group: '标题',
      span: 'full',
    },
    {
      key: 'templateCode',
      label: '报告模板',
      group: '报告来源与刷新',
      type: 'report-template',
      default: '',
      span: 'full',
      help: '直接从报告模板目录选择，或留空以跨全部模板查找最新成功报告；导入、排队和失败记录会被自动跳过。',
    },
    {
      key: 'orderBy',
      label: '最新排序口径',
      group: '报告来源与刷新',
      type: 'enum',
      default: 'period',
      span: 'half',
      options: [
        { value: 'period', label: '按最新报告期优先' },
        { value: 'created_at', label: '按最近生成时间优先' },
      ],
      help: '默认按最新报告期排序，补算历史旧期报告不会把大屏上的当期最新报告顶掉。',
    },
    {
      key: 'refreshSeconds',
      label: '刷新间隔（秒）',
      group: '报告来源与刷新',
      type: 'number',
      default: 30,
      min: 0,
      max: 3600,
      span: 'half',
      help: '设置多久检查一次新报告。0 关闭自动刷新，仍可手动刷新。1 至 9 秒按 10 秒执行，检查本身不会生成报告。',
    },
    {
      key: 'fitWidth',
      label: '自适应卡片宽度缩放',
      group: '报告来源与刷新',
      type: 'boolean',
      default: true,
      span: 'full',
      help: '开启后按大屏卡片宽度等比缩放 Word 页面，避免出现横向滚动条或内容被裁切。',
    },
  ],
  bindings: [],
  component: () => import('./Component.vue'),
})
