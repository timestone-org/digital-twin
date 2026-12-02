/** @fileoverview 最新成功报告的独立展示节点。 */
import { defineModule } from '../../registry'

export default defineModule({
  type: 'report-view',
  displayName: '报告展示',
  category: '数据',
  icon: 'table',
  description:
    '报告展示节点按模板编码呈现最新一份成功生成的报告，适合报告弹窗或持续展示区域。实时监测指标应使用信息卡片，节点不会把尚未完成的任务当成报告。正文与图表来自生成时的文件和快照，支持刷新与 Word 下载；未选编码时查询全部模板。报告读取遵守登录和报告权限，匿名公开屏不开放私有报告。',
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
      label: '报告模板编码',
      group: '报告来源与刷新',
      type: 'string',
      default: '',
      span: 'full',
      help: '复制「报告模板」中的模板编码，需与目录中的编码完全一致。留空会跨模板查找最新成功生成的报告，导入、排队和失败记录会被跳过。',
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
  ],
  bindings: [],
  component: () => import('./Component.vue'),
})
