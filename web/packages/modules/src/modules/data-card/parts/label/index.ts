/**
 * @fileoverview 数据卡片名称部件定义，用于展示数据格名称与外观配置。
 */
import { defineCardPart } from '../../../../cardParts/define'

export default defineCardPart({
  kind: 'label',
  label: '名称',
  icon: 'type',
  hint: '显示数据格的名称。名称为空时不显示此项。',
  slots: [],
  fields: [
    {
      key: 'dot',
      label: '前导圆点',
      type: 'boolean',
      default: false,
      span: 'half',
      help: '在名称前显示圆点，颜色与数据格的基色一致。',
    },
    {
      key: 'size',
      label: '字号 (px)',
      type: 'range',
      default: 12,
      min: 8,
      max: 48,
      step: 1,
      span: 'half',
    },
    {
      key: 'tone',
      label: '文字色',
      type: 'enum',
      default: 'secondary',
      span: 'half',
      options: [
        { value: 'secondary', label: '次要' },
        { value: 'primary', label: '正文' },
        { value: 'title', label: '标题色' },
        { value: 'accent', label: '强调色' },
        { value: 'cell', label: '跟随格基色' },
      ],
    },
    {
      key: 'opacity',
      label: '透明度',
      type: 'range',
      default: 1,
      min: 0.2,
      max: 1,
      step: 0.05,
      span: 'half',
    },
  ],
  component: () => import('./Label.vue'),
})
