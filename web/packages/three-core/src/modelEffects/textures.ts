/**
 * @fileoverview 模型特效的程序化贴图工厂：拉丝金属、柔光晕斑、雾滴、方向箭头。
 * 无 DOM 2D 上下文时退回 1×1 DataTexture，保证无头单测环境不崩。
 */
import * as THREE from 'three'

function fallbackTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array([255, 255, 255, 255]),
    1,
    1,
    THREE.RGBAFormat,
  )
  tex.needsUpdate = true
  return tex
}

function makeCanvas(
  width: number,
  height: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
): THREE.Texture {
  if (typeof document === 'undefined') return fallbackTexture()
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (ctx === null) return fallbackTexture()
  draw(ctx)
  const texture = new THREE.CanvasTexture(canvas)
  texture.needsUpdate = true
  return texture
}

/** 工业拉丝金属微纹理（用作 bumpMap / roughnessMap）。 */
export function createBrushedMetalTexture(): THREE.Texture {
  const tex = makeCanvas(256, 256, (ctx) => {
    ctx.fillStyle = '#808080'
    ctx.fillRect(0, 0, 256, 256)
    let seed = 42
    const rand = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    for (let y = 0; y < 256; y++) {
      const shade = Math.round(114 + (rand() - 0.5) * 34)
      ctx.fillStyle = `rgb(${shade},${shade},${shade})`
      ctx.fillRect(0, y, 256, 1)
    }
    for (let i = 0; i < 420; i++) {
      const shade = Math.round(100 + rand() * 58)
      ctx.fillStyle = `rgba(${shade},${shade},${shade},0.35)`
      ctx.fillRect(rand() * 256, rand() * 256, 20 + rand() * 70, 1)
    }
  })
  tex.wrapS = THREE.RepeatWrapping
  tex.wrapT = THREE.RepeatWrapping
  tex.repeat.set(3, 3)
  return tex
}

/** 中心高亮、边缘柔和衰减的径向光晕贴图。 */
export function createGlowSpriteTexture(): THREE.Texture {
  return makeCanvas(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62)
    g.addColorStop(0, 'rgba(255,255,255,1)')
    g.addColorStop(0.28, 'rgba(255,255,255,0.75)')
    g.addColorStop(0.65, 'rgba(255,255,255,0.18)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 128, 128)
  })
}

/** 雾气/柔云状粒子贴图。 */
export function createSoftMistTexture(): THREE.Texture {
  return makeCanvas(128, 128, (ctx) => {
    const g = ctx.createRadialGradient(64, 64, 6, 64, 64, 60)
    g.addColorStop(0, 'rgba(255,255,255,0.72)')
    g.addColorStop(0.45, 'rgba(255,255,255,0.34)')
    g.addColorStop(1, 'rgba(255,255,255,0)')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, 128, 128)
  })
}

/** 三联高对比风向箭头贴图（`>>>`）。 */
export function createChevronTexture(): THREE.Texture {
  return makeCanvas(256, 128, (ctx) => {
    ctx.clearRect(0, 0, 256, 128)
    ctx.lineCap = 'round'
    ctx.lineJoin = 'round'
    const offsets = [58, 118, 178]
    const alphas = [0.42, 0.72, 1]
    offsets.forEach((cx, idx) => {
      ctx.strokeStyle = `rgba(255,255,255,${alphas[idx] ?? 1})`
      ctx.lineWidth = 14
      ctx.beginPath()
      ctx.moveTo(cx - 24, 24)
      ctx.lineTo(cx + 20, 64)
      ctx.lineTo(cx - 24, 104)
      ctx.stroke()
    })
  })
}
