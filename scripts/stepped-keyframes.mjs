// node scripts/stepped-keyframes.mjs — пересчитывает @keyframes aurora и pulse в src/renderer/src/styles/theme.css.
// Кривая замедления заложена в сами кадры, между ними — steps() с заданной частотой (фон 30 в секунду, пульс 60):
// плавная CSS-анимация перерисовывает окно на каждом кадре монитора (на 500 Гц — 44% ядра, со ступенями — 11–18%).
// Значения кадров меняются здесь, а не в CSS.
import { readFileSync, writeFileSync } from 'node:fs'

function bezier(x1, y1, x2, y2) {
  const cx = (t, a, b) => 3 * a * t * (1 - t) ** 2 + 3 * b * t * t * (1 - t) + t ** 3
  return (x) => {
    let lo = 0, hi = 1
    for (let i = 0; i < 40; i++) {
      const m = (lo + hi) / 2
      if (cx(m, x1, x2) < x) lo = m
      else hi = m
    }
    return cx((lo + hi) / 2, y1, y2)
  }
}
const easeInOut = bezier(0.42, 0, 0.58, 1)
const easeOut = bezier(0, 0, 0.58, 1)
const r = (v, d = 3) => +v.toFixed(d)
const pct = (v) => `${r(v * 100, 3)}%`

// segments: [{from, to}] — значения в начале и конце отрезка, ease — кривая отрезка; sub — частей на отрезок.
function frames(segments, totalSec, fps, sub, ease, fmt) {
  const out = []
  const segLen = 1 / segments.length
  segments.forEach((seg, si) => {
    for (let k = 0; k < sub; k++) {
      const p = k / sub
      const at = si * segLen + p * segLen
      const v = seg.map(([a, b]) => a + (b - a) * ease(p))
      const steps = Math.max(1, Math.round((totalSec * segLen) / sub * fps))
      out.push(`  ${pct(at)} {\n    ${fmt(v)}\n    animation-timing-function: steps(${steps});\n  }`)
    }
  })
  const last = segments.at(-1).map(([, b]) => b)
  out.push(`  100% {\n    ${fmt(last)}\n  }`)
  return out.join('\n')
}

// aurora: 26 с, 0 → 50% → 100%, ease-in-out на каждом отрезке; [tx%, ty%, scale].
const aurora = frames(
  [
    [[0, 4], [0, 3], [1, 1.06]],
    [[4, -3], [3, 2], [1.06, 1.02]]
  ],
  26, 30, 8, easeInOut,
  ([x, y, s]) => `transform: translate3d(${r(x, 3)}%, ${r(y, 3)}%, 0) scale(${r(s, 4)});`
)
// pulse: 1,8 с, ease-out; [scale, opacity].
const pulse = frames([[[1, 3.2], [0.55, 0]]], 1.8, 60, 6, easeOut, ([s, o]) => `transform: scale(${r(s, 3)});\n    opacity: ${r(o, 3)};`)

const file = process.argv[2] ?? new URL('../src/renderer/src/styles/theme.css', import.meta.url)
let css = readFileSync(file, 'utf8')
const replace = (name, body) => {
  const re = new RegExp(`@keyframes ${name} \\{[\\s\\S]*?\\n\\}\\n`)
  if (!re.test(css)) throw new Error('no ' + name)
  css = css.replace(re, `@keyframes ${name} {\n${body}\n}\n`)
}
replace('aurora', aurora)
replace('pulse', pulse)
writeFileSync(file, css)
console.log(aurora.split('\n').length, pulse.split('\n').length)
