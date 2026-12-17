/** @fileoverview Umo 页面匹配、页眉页脚预览、探针列映射、边距容量校验与稳定 node_id 匹配。 */
import { describe, expect, it } from 'vitest'
import { columnsFromProbe } from '@/pages/Reports/Editor/scripts/apiSourceForm'
import {
  nodeSignature,
  previewByIdMap,
  previewSignatures,
  previewValue,
} from '@/pages/Reports/Editor/scripts/documentPreview'
import { moveKey } from '@/pages/Reports/Editor/scripts/nodeForm'
import { marginsFitPaperError } from '@/pages/Reports/Editor/scripts/pageForm'
import {
  extractReportAssetKey,
  formatHeaderFooterCss,
  matchPresetPageSize,
  resolvePaperWidthCm,
} from '@/pages/Reports/Editor/scripts/umoConfig'

describe('Umo 页面与资源辅助', () => {
  it('识别标准纸张预设并按方向计算纸宽', () => {
    expect(matchPresetPageSize(21, 29.7)).toBe('A4')
    expect(matchPresetPageSize(29.7, 42)).toBe('A3')
    expect(matchPresetPageSize(21.59, 27.94)).toBe('Letter')
    expect(matchPresetPageSize(21.59, 35.56)).toBe('Legal')
    expect(matchPresetPageSize(18, 25)).toBe('custom')
    expect(resolvePaperWidthCm({ size: 'A4', orientation: 'portrait' })).toBe(
      21,
    )
    expect(resolvePaperWidthCm({ size: 'A4', orientation: 'landscape' })).toBe(
      29.7,
    )
  })

  it('格式化页眉页脚占位符与提取内嵌图片 asset_key', () => {
    expect(
      formatHeaderFooterCss(
        '第 {{page}}/{{total_pages}} 页 · {{period}}',
        '2026-11',
      ),
    ).toBe('"第 1/1 页 · 2026-11"')
    expect(formatHeaderFooterCss('', '2026-11')).toBe('""')
    expect(
      extractReportAssetKey('/api/v1/platform/report-assets/abc-123.png'),
    ).toBe('abc-123.png')
    expect(extractReportAssetKey('https://example.com/a.png')).toBeNull()
  })
})

describe('稳定 node_id、列顺序、探针映射与边距容量', () => {
  it('上方增删段落导致路径偏移时，带 node_id 的节点依然命中试算结果', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'dsTable',
          attrs: { node_id: 'tbl-1', table: 'energy', keys: ['kwh'] },
        },
      ],
    }
    const sigs = previewSignatures(doc)
    const nodes = {
      'content.0': {
        kind: 'dsTable',
        columns: ['时间', '电量'],
        rows: [['11-01', '10']],
      },
    }
    const preview = {
      period: '2026-11',
      nodes,
      signatures: sigs,
      byId: previewByIdMap(doc, nodes, sigs),
    }
    const sig = nodeSignature('dsTable', {
      node_id: 'tbl-1',
      table: 'energy',
      keys: ['kwh'],
    })
    // 即使路径已后移到 content.3，按 node_id 仍能保留预览
    expect(previewValue(preview, 'content.3', sig, 'tbl-1')).toEqual(
      nodes['content.0'],
    )
    // 一旦修改字段配置，指纹不匹配立刻失效
    const changedSig = nodeSignature('dsTable', {
      node_id: 'tbl-1',
      table: 'energy',
      keys: ['kwh', 'water'],
    })
    expect(previewValue(preview, 'content.3', changedSig, 'tbl-1')).toBeNull()
  })

  it('一键探针映射保留同 Pointer 已有列名，列重排与边距校验生效', () => {
    const mapped = columnsFromProbe(
      {
        http_status: 200,
        duration_ms: 12,
        detected_rows_pointer: '/data',
        detected_row_shape: 'auto',
        row_count: 2,
        suggested_columns: [
          { key: 'p', name: 'p', pointer: '/power', data_type: 'number' },
          { key: 't', name: 't', pointer: '/temp', data_type: 'number' },
        ],
      },
      [{ key: 'kwh', name: '用电量', pointer: '/power', data_type: 'number' }],
    )
    expect(mapped[0]).toMatchObject({ key: 'kwh', name: '用电量' })
    expect(mapped[1]).toMatchObject({ key: 't', pointer: '/temp' })

    expect(moveKey(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(moveKey(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b'])

    expect(
      marginsFitPaperError('A4', 'portrait', 21, 29.7, {
        top: 2.54,
        bottom: 2.54,
        left: 9.5,
        right: 9.5,
      }),
    ).toContain('左右边距')
  })
})
