/**
 * @fileoverview 将输入 GLB 模型按指定简化比例压缩并输出到目标路径。
 */
import { NodeIO } from '@gltf-transform/core'
import { ALL_EXTENSIONS } from '@gltf-transform/extensions'
import { draco, simplify, weld } from '@gltf-transform/functions'
import draco3d from 'draco3dgltf'
import { MeshoptSimplifier } from 'meshoptimizer'

const SIMPLIFY_ERROR = 0.001 // 网格简化误差容差
const ARG_COUNT = 3 // 命令行参数数量

/** 读取命令行参数并执行模型压缩与写出。 */
async function main() {
  const args = process.argv.slice(2)
  if (args.length !== ARG_COUNT) {
    throw new Error('用法：compress-model.mjs <输入> <输出> <简化比例>')
  }
  const [input, output, rawRatio] = args
  const ratio = Number(rawRatio)
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio > 1) {
    throw new Error(`简化比例必须落在 (0,1]：${rawRatio}`)
  }

  const io = new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({
      'draco3d.decoder': await draco3d.createDecoderModule(),
      'draco3d.encoder': await draco3d.createEncoderModule(),
    })

  const document = await io.read(input)
  await MeshoptSimplifier.ready

  const steps = [weld()]
  if (ratio < 1) {
    steps.push(simplify({ simplifier: MeshoptSimplifier, ratio, error: SIMPLIFY_ERROR }))
  }
  steps.push(draco())
  await document.transform(...steps)

  await io.write(output, document)
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
  process.exit(1)
})
