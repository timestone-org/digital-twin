/**
 * @fileoverview 数据表格外观预设定义，提供密集矩阵、台账清单、大屏看板与前十行配置模板。
 */
import type { ConfigPreset } from '@dt/contracts'

// 数据表格内置外观预设
export const DATA_TABLE_PRESETS: ConfigPreset[] = [
  {
    id: 'dense-matrix',
    label: '密集矩阵',
    hint: '使用紧凑行高、斑马纹与固定表头，适合在中等尺寸模块中展示多设备、多列数据。',
    config: {
      grouping: false,
      density: 'compact',
      striped: true,
      showHeader: true,
      headerSticky: true,
      gridLines: 'horizontal',
      maxRows: 0,
      headSize: 11,
      nameSize: 12,
      valueSize: 13,
      nameTone: 'secondary',
      valueColor: '',
    },
  },
  {
    id: 'ledger',
    label: '台账清单',
    hint: '使用标准行高与横纵网格线，适合逐列读取数据；通过网格线区分单元格，不使用斑马纹。',
    config: {
      grouping: false,
      density: 'normal',
      striped: false,
      showHeader: true,
      headerSticky: true,
      gridLines: 'both',
      maxRows: 0,
      headSize: 12,
      nameSize: 13,
      valueSize: 14,
      nameTone: 'primary',
      valueColor: '',
    },
  },
  {
    id: 'wall-board',
    label: '大屏看板',
    hint: '使用宽松行高与大号读数，并隐藏网格线，适合远距离查看少量数据。',
    config: {
      grouping: false,
      density: 'loose',
      striped: true,
      showHeader: true,
      headerSticky: false,
      gridLines: 'none',
      maxRows: 0,
      headSize: 14,
      nameSize: 16,
      valueSize: 20,
      nameTone: 'title',
      valueColor: '',
    },
  },
  {
    id: 'top-ten',
    label: '前十行',
    hint: '使用紧凑布局并仅显示前 10 行；其余行不参与渲染，仅在表格下方显示截断说明。',
    config: {
      grouping: false,
      density: 'compact',
      striped: true,
      showHeader: true,
      headerSticky: true,
      gridLines: 'horizontal',
      maxRows: 10,
      headSize: 11,
      nameSize: 12,
      valueSize: 13,
      nameTone: 'secondary',
      valueColor: '',
    },
  },
]
