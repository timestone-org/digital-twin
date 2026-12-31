/** @fileoverview 锁定每个内置模块的示例、外观能力、2D 预置样式、卡片部件与子编辑器文档结构。 */
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { normalizeTwinConfig } from '@dt/twin-config'
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_EDGE_PRESET_DEFS,
  effectiveSlotsOf,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import { createDocumentSchemaReader } from '../../../scripts/module-guide/document-schema'
import { BUILTIN_CARD_PARTS } from '../src/modules/data-card/parts'
import { registerBuiltinModules } from '../src/registerBuiltins'
import { listModules } from '../src/registry'

/** 导出内置 2D 孪生节点样式、有效槽位与连线样式目录。 */
function exportTwin2dPresets() {
  return {
    nodeStyles: TWIN_2D_BUILTIN_NODE_STYLES.map((style) => {
      const sample = normalizeTwin2dConfig({
        nodes: [
          { id: 'sample', styleId: style.id, x: 0, y: 0, label: style.name },
        ],
      })
      const effectiveSlots = effectiveSlotsOf(sample, 'sample').map((slot) => ({
        key: slot.key,
        label: slot.label,
        kind: slot.kind,
        unit: slot.unit,
      }))
      return {
        id: style.id,
        name: style.name,
        category: style.category,
        size: style.size,
        ports: style.ports.map((port) => port.id),
        effectiveSlots,
      }
    }),
    edgeStyles: TWIN_2D_EDGE_PRESET_DEFS.map((edge) => ({
      id: edge.id,
      name: edge.name,
    })),
  }
}

/** 导出数据卡片内置部件与各部件消费的子槽清单。 */
function exportCardParts() {
  return BUILTIN_CARD_PARTS.map((part) => ({
    kind: part.kind,
    label: part.label,
    hint: part.hint,
    slots: [...part.slots],
  }))
}

/** 验证作者指南快照覆盖全部注册模块、联动声明与孪生子文档结构。 */
it('手册覆盖注册模块、联动和孪生子文档', async () => {
  registerBuiltinModules()
  const modules = Object.fromEntries(
    [...listModules()]
      .sort((a, b) => a.type.localeCompare(b.type, 'en'))
      .map((m) => [
        m.type,
        {
          example: m.preview ?? {},
          chromeConfigurable: m.chromeConfigurable ?? true,
          unsupportedChromeKeys: m.unsupportedChromeKeys ?? [],
          interactionEvents: m.interactionEvents ?? ['click'],
        },
      ]),
  )
  const documentSchema = createDocumentSchemaReader()
  const schemas = {
    compute: documentSchema('packages/contracts/src/binding.ts', 'ComputeSpec'),
    bindingDetail: documentSchema(
      'packages/contracts/src/binding.ts',
      'BindingDetail',
    ),
    transform: documentSchema(
      'packages/contracts/src/binding.ts',
      'BindingTransform',
    ),
    twin: documentSchema('packages/twin-config/src/types.ts', 'TwinConfig'),
    twin2d: documentSchema('packages/twin2d/src/types.ts', 'Twin2dConfig'),
    interactions: documentSchema(
      'packages/contracts/src/interaction.ts',
      'InteractionRule',
    ),
  }
  const path = join(
    process.cwd(),
    '../server/services/platform-server/src/platform_server/apps/mcp/authoring_specs.json',
  )
  await expect(
    JSON.stringify(
      {
        modules,
        schemas,
        documentDefaults: {
          twin: normalizeTwinConfig({}),
          twin2d: normalizeTwin2dConfig({}),
        },
        twin2dPresets: exportTwin2dPresets(),
        cardParts: exportCardParts(),
      },
      null,
      2,
    ) + '\n',
  ).toMatchFileSnapshot(path)
})
