/** @fileoverview 锁定每个内置模块的示例、外观能力和子编辑器文档结构。 */
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { normalizeTwinConfig } from '@dt/twin-config'
import { normalizeTwin2dConfig } from '@dt/twin2d'
import { createDocumentSchemaReader } from '../../../scripts/module-guide/document-schema'
import { registerBuiltinModules } from '../src/registerBuiltins'
import { listModules } from '../src/registry'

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
      },
      null,
      2,
    ) + '\n',
  ).toMatchFileSnapshot(path)
})
