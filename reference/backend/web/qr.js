/**
 * Draws a QR code, without a library: one size (version 5, 37 × 37 modules, error correction L), which holds
 * up to 106 bytes. The pages' links are about 65. ISO/IEC 18004 has the tables and the order of the steps.
 */
const SIZE = 37
const DATA = 108
const CORRECTION = 26

// Reed-Solomon over GF(256), as the standard defines it.
const EXP = []
const LOG = []
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x
  LOG[x] = i
  x = x & 128 ? (x << 1) ^ 0x11d : x << 1
}
const multiply = (a, b) => (a && b ? EXP[(LOG[a] + LOG[b]) % 255] : 0)

function correction(data) {
  let generator = [1]
  for (let i = 0; i < CORRECTION; i++) {
    const next = [...generator, 0]
    generator.forEach((factor, j) => { next[j + 1] ^= multiply(factor, EXP[i]) })
    generator = next
  }
  const rest = [...data, ...Array(CORRECTION).fill(0)]
  for (let i = 0; i < data.length; i++) {
    const factor = rest[i]
    generator.forEach((g, j) => { rest[i + j] ^= multiply(g, factor) })
  }
  return rest.slice(data.length)
}

/** The text as the code's bytes: mode "byte", length, text, padding, error correction. */
function codewords(text) {
  const bytes = [...new TextEncoder().encode(text)]
  if (bytes.length > DATA - 2) throw new Error('too long for this QR code')
  const bits = ['0100', ...[bytes.length, ...bytes].map((b) => b.toString(2).padStart(8, '0')), '0000'].join('')
  const data = bits.match(/.{8}/g).map((b) => parseInt(b, 2))
  for (let pad = 0xec; data.length < DATA; pad ^= 0xec ^ 0x11) data.push(pad)
  return [...data, ...correction(data)]
}

/** The code as rows of booleans; true is dark. */
export function qrModules(text) {
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill(null))
  const square = (row, column, size, dark) => {
    for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (grid[row + r]?.[column + c] !== undefined) grid[row + r][column + c] = dark(Math.max(Math.abs(r - (size - 1) / 2), Math.abs(c - (size - 1) / 2)))
  }
  // Three corner marks with their white edge, one small mark, and the dotted lines between the corners.
  for (const [row, column] of [[-1, -1], [-1, SIZE - 8], [SIZE - 8, -1]]) square(row, column, 9, (ring) => ring !== 2 && ring !== 4)
  square(28, 28, 5, (ring) => ring !== 1)
  for (let i = 8; i < SIZE - 8; i++) grid[6][i] = grid[i][6] = i % 2 === 0
  // Error correction L with mask 0, twice.
  const format = 0b111011111000100
  for (let i = 0; i < 15; i++) {
    const dark = ((format >> i) & 1) === 1
    grid[i < 6 ? i : i < 8 ? i + 1 : SIZE - 15 + i][8] = dark
    grid[8][i < 8 ? SIZE - 1 - i : i === 8 ? 7 : 14 - i] = dark
  }
  grid[SIZE - 8][8] = true

  // The bits, in columns of two from the right, up and down in turn, past everything drawn above.
  const bits = codewords(text).flatMap((byte) => [7, 6, 5, 4, 3, 2, 1, 0].map((i) => (byte >> i) & 1))
  let next = 0
  for (let right = SIZE - 1, up = true; right > 0; right -= 2, up = !up) {
    if (right === 6) right = 5
    for (let i = 0; i < SIZE; i++) {
      const row = up ? SIZE - 1 - i : i
      for (const column of [right, right - 1]) if (grid[row][column] === null) grid[row][column] = ((bits[next++] ?? 0) ^ ((row + column) % 2 === 0 ? 1 : 0)) === 1
    }
  }
  return grid
}

/** The code as an SVG element, with the white edge that scanners need. */
export function qrCode(text) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', `-4 -4 ${SIZE + 8} ${SIZE + 8}`)
  svg.setAttribute('shape-rendering', 'crispEdges')
  svg.setAttribute('role', 'img')
  svg.setAttribute('aria-label', 'QR code')
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
  path.setAttribute('d', qrModules(text).flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ''))).join(''))
  svg.append(path)
  return svg
}
