/**
 * @fileoverview 数据卡片状态徽标部件定义，根据 state 槽展示状态徽标。
 */
import { defineCardPart } from '../../../../cardParts/define'

export default defineCardPart({
  kind: 'badge',
  label: '状态徽标',
  icon: 'activity',
  hint: '根据 state 槽显示运行、待机、报警或离线状态。缺少读数时显示占位符，悬停可查看原因。编辑时显示「未知」。',
  slots: ['state'],
  fields: [
    {
      key: 'style',
      label: '样式',
      type: 'enum',
      default: 'outline',
      span: 'half',
      options: [
        { value: 'outline', label: '描边' },
        { value: 'solid', label: '实心' },
        { value: 'dot', label: '只留圆点' },
      ],
    },
    {
      key: 'text',
      label: '覆盖文案',
      type: 'string',
      default: '',
      span: 'half',
      placeholder: '留空则按状态显示',
      help: '填写后固定显示指定文字，状态指示点仍按实际状态变色。',
    },
  ],
  component: () => import('./Badge.vue'),
})
