import { useRef, useState } from 'react'

/* ------------------------------------------------------------------ *
 * 摇杆：拇指按住圆圈往哪边推，人物就往哪边走（上 = 往镜头前方）。
 * onMove(x, y)：x 向右、y 向上，各 -1…1；放手回 (0, 0)。
 * ------------------------------------------------------------------ */

const SIZE = 120
const KNOB = 52

export function Joystick({ onMove, label }: { onMove: (x: number, y: number) => void; label: string }) {
  const base = useRef<HTMLDivElement>(null)
  const [knob, setKnob] = useState({ x: 0, y: 0 })
  const active = useRef<number | null>(null)

  function move(e: React.PointerEvent) {
    const r = base.current?.getBoundingClientRect()
    if (!r) return
    const max = (SIZE - KNOB) / 2
    let dx = e.clientX - (r.left + r.width / 2)
    let dy = e.clientY - (r.top + r.height / 2)
    const d = Math.hypot(dx, dy)
    if (d > max) {
      dx = (dx / d) * max
      dy = (dy / d) * max
    }
    setKnob({ x: dx, y: dy })
    onMove(dx / max, -dy / max)
  }
  function end() {
    active.current = null
    setKnob({ x: 0, y: 0 })
    onMove(0, 0)
  }

  return (
    <div
      ref={base}
      role="application"
      aria-label={label}
      className="relative touch-none rounded-full border-2 border-white/70 bg-black/25 select-none"
      style={{ width: SIZE, height: SIZE }}
      onPointerDown={(e) => {
        active.current = e.pointerId
        e.currentTarget.setPointerCapture(e.pointerId)
        move(e)
      }}
      onPointerMove={(e) => active.current === e.pointerId && move(e)}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
    >
      <div
        className="absolute rounded-full bg-white/90 shadow"
        style={{
          width: KNOB,
          height: KNOB,
          left: (SIZE - KNOB) / 2 + knob.x,
          top: (SIZE - KNOB) / 2 + knob.y,
        }}
      />
    </div>
  )
}
