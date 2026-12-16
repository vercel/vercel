// Generated from the approved Unwind HTML sources: shared waiting, geometric completion and auth reveal.
const {
  waitingFrame,
  settledFrame,
  entrance,
  period,
  finishFrame,
  finishDuration,
} = (() => {
  // Opus motion, completion retimed to three seconds by Codex.
  // Unwind, waiting: the sliced prism never stops unwinding. The entrance hands its last momentum to one
  // unhurried half-turn per period that climbs the stack as a helix, base leading, apex following.
  // A half-turn maps each chamfered slice onto itself, so the loop is exact; between turns the mark creeps through face-on.
  const ROWS = 8;
  const BASE = 21;
  const DEPTH = 8;
  const CHAMFER = 0.5;
  const TURN = Math.PI * 2.5;
  const SPIN = 2;
  const BIRTH = 0.02;
  const LAG = 0.045;
  const GROW = 0.34;
  const PEAK = (TURN * 2.4) / SPIN;
  const SETTLE = 0.5;
  const DRAG = 3;
  const REACH = 24;
  const LABEL_AT = 1.95;
  const TYPE = 0.045;
  const FADE = 0.1;
  const T0 = 1.56; // loop phase origin: the base is already easing out of face-on as the entrance lands
  const DWELL = 0.8; // turn speed swings between 1 - DWELL and 1 + DWELL of the mean, never zero
  const CLIMB = 0.12; // seconds per row the half-turn trails up from base to apex
  const PUSH = 0.7; // field drag behind the passing edge, in radians of turn
  const LATE = 0.5; // field drag peaks just after the edge passes
  const GLOW = 0.3;
  const SHEEN = 0.85; // bevels catch the key light only while turning
  const LEN = Math.hypot(0.507, 0.862);
  const LX = -0.507 / LEN,
    LZ = -0.862 / LEN,
    LIT = -LZ;
  const S = Math.SQRT1_2;
  const NORMALS = [
    [0, -1],
    [S, -S],
    [1, 0],
    [S, S],
    [0, 1],
    [-S, S],
    [-1, 0],
    [-S, -S],
  ];

  const entrance = 2.4;
  const period = 7;

  const clamp = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
  const smooth = n => n * n * (3 - 2 * n);
  const easeOut = n => 1 - (1 - n) ** 3;
  const lerp = (a, b, s) => a * (1 - s) + b * s;
  const toneOf = n => Math.max(0, Math.min(255, Math.round(n)));
  const bit = (u, r) => {
    let h = Math.imul(u, 374761393) ^ Math.imul(r + 11, 668265263);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return (h >>> 15) & 1 ? '1' : '0';
  };
  const checkTime = time => {
    if (typeof time !== 'number' || !Number.isFinite(time) || time < 0)
      throw new RangeError('time must be a finite number of seconds >= 0');
  };
  const checkLayout = (width, alignment) => {
    if (width !== 30 && width !== 60)
      throw new RangeError('width must be 30 or 60');
    if (alignment !== 'left' && alignment !== 'center')
      throw new RangeError('alignment must be left or center');
  };

  // One row's object state: yaw and its velocity, growth, field energy, bevel sheen, field drag and reveal.
  function rowAt(t, r) {
    const tau = t - BIRTH - (ROWS - 1 - r) * LAG,
      q = 1 - clamp(tau / SPIN);
    const E = (TURN * (8 * q ** 3 - 3 * q ** 4)) / 5;
    const vE =
      tau > 0 && tau < SPIN
        ? (-TURN * (24 * q * q - 12 * q ** 3)) / (5 * SPIN)
        : 0;
    const phi = (t - T0 - (ROWS - 1 - r) * CLIMB) / period,
      f = phi - Math.floor(phi),
      w = 2 * Math.PI * f;
    const turn = (1 - Math.cos(w)) / 2,
      g = easeOut(clamp(tau / GROW));
    const settle = 1 - smooth(clamp((tau - SPIN + SETTLE) / SETTLE));
    return {
      th: E - Math.PI * f + (DWELL / 2) * Math.sin(w),
      v: vE - (Math.PI / period) * (1 - DWELL * Math.cos(w)),
      g,
      e: g * Math.min(1, Math.abs(vE) / PEAK + GLOW * turn),
      live: settle + (1 - settle) * SHEEN * turn,
      drag: E - (PUSH * (1 - Math.cos(w - LATE))) / 2,
      reach: tau / 0.45,
    };
  }
  const restRow = () => ({
    th: 0,
    v: 0,
    g: 1,
    e: 0,
    live: 0,
    drag: 0,
    reach: 9,
  });

  function labelAt(t) {
    const mix = [];
    for (let i = 0; i < 6; i++) {
      const start = LABEL_AT + i * TYPE;
      mix.push(t < start ? 0 : smooth(clamp((t - start) / FADE)));
    }
    return {
      mix,
      keep: t < LABEL_AT ? 1 : 1 - smooth(clamp((t - LABEL_AT) / FADE)),
    };
  }

  function render(rows, mix, keep, width, alignment) {
    const c = alignment === 'left' ? 12 : width / 2 - 4,
      span = Math.max(c, width - c);
    const grid = [];
    for (let r = 0; r < ROWS; r++) {
      const { th, g, e, live, drag, reach } = rows[r];
      const row = [];
      for (let x = 0; x < width; x++) {
        const dx = x + 0.5 - c,
          nx = dx / span;
        const k = 0.35 + 0.65 / (1 + (dx / REACH) ** 2);
        const vis = smooth(clamp((reach - Math.abs(nx)) / 0.3));
        const tone = toneOf((20 + 30 * e * k) * (1 - 0.72 * nx * nx) * vis);
        row.push(
          tone >= 3 ? [bit(x - Math.round(drag * DRAG * k), r), tone] : [' ', 0]
        );
      }
      if (g > 0) {
        const hw = (((BASE / 2) * (r + 0.5)) / ROWS) * g,
          hd = (DEPTH / 2) * g;
        const ch = Math.min(CHAMFER * g, hw / 2, hd / 2);
        const cs = Math.cos(th),
          sn = Math.sin(th);
        const at = (px, pz) => c + px * cs + pz * sn;
        const front = 244 - 2.6 * r,
          fade = 0.5 + 0.5 * g;
        const loop = [
          [-hw + ch, -hd],
          [hw - ch, -hd],
          [hw, -hd + ch],
          [hw, hd - ch],
          [hw - ch, hd],
          [-hw + ch, hd],
          [-hw, hd - ch],
          [-hw, -hd + ch],
        ];
        const faces = [];
        for (let i = 0; i < 8; i++) {
          const [n0, n1] = NORMALS[i];
          const nx = n0 * cs + n1 * sn,
            nz = -n0 * sn + n1 * cs;
          if (nz >= -1e-9) continue;
          const lit = Math.max(0, nx * LX + nz * LZ);
          let tone;
          if (i % 4 === 0)
            tone =
              56 +
              (front - 56) * Math.min(1, lit / LIT) +
              12 * smooth(clamp((lit - LIT) / (1 - LIT)));
          else if (i % 4 === 2) tone = 40 + 104 * lit;
          else tone = front + (48 + 207 * lit ** 6 - front) * live;
          const p = at(...loop[i]),
            q = at(...loop[(i + 1) % 8]);
          faces.push([Math.min(p, q), Math.max(p, q), tone * fade]);
        }
        let lo = Infinity,
          hi = -Infinity;
        for (const f of faces) {
          lo = Math.min(lo, f[0]);
          hi = Math.max(hi, f[1]);
        }
        let first = -1,
          last = -1;
        for (
          let x = Math.max(0, Math.floor(lo));
          x < Math.min(width, Math.ceil(hi));
          x++
        ) {
          let cover = 0,
            ink = 0;
          for (const [l, h, tone] of faces) {
            const k = Math.max(0, Math.min(x + 1, h) - Math.max(x, l));
            cover += k;
            ink += k * tone;
          }
          if (cover < 0.34) continue;
          const tone = ink / cover;
          let cell;
          if (cover >= 0.72) cell = ['█', tone];
          else if (lo > x && hi >= x + 1) cell = ['▐', tone];
          else if (hi < x + 1 && lo <= x) cell = ['▌', tone];
          else cell = ['█', tone * cover];
          const v = toneOf(cell[1]);
          if (v <= 0) continue;
          row[x] = [cell[0], v];
          if (first < 0) first = x;
          last = x;
        }
        if (first > 0) row[first - 1] = [' ', 0];
        if (last >= 0 && last < width - 1) row[last + 1] = [' ', 0];
      }
      grid.push(row);
    }
    const ly = 7,
      lx = c + 12;
    for (const x of [lx - 1, lx + 6, lx + 7]) {
      if (x < 0 || x >= width) continue;
      const tone = toneOf(grid[ly][x][1] * keep);
      grid[ly][x] = tone >= 3 ? [grid[ly][x][0], tone] : [' ', 0];
    }
    for (let i = 0; i < 6; i++) {
      const m = mix[i];
      if (m <= 0) continue;
      const tone = toneOf(grid[ly][lx + i][1] * (1 - m) + 176 * m);
      grid[ly][lx + i] = tone > 0 ? ['Vercel'[i], tone] : [' ', 0];
    }
    return grid;
  }

  /** @returns {Array<Array<[string, number]>>} */
  function waitingFrame(time, width = 60, alignment = 'left') {
    checkTime(time);
    checkLayout(width, alignment);
    const rows = [];
    for (let r = 0; r < ROWS; r++) rows.push(rowAt(time, r));
    const { mix, keep } = labelAt(time);
    return render(rows, mix, keep, width, alignment);
  }

  /** @returns {Array<Array<[string, number]>>} */
  function settledFrame(width = 60, alignment = 'left') {
    checkLayout(width, alignment);
    return render(
      Array.from({ length: ROWS }, restRow),
      [1, 1, 1, 1, 1, 1],
      0,
      width,
      alignment
    );
  }

  // Completion inherits the waiting pose and shares its exact renderer, so
  // both handoffs use identical geometry, glyphs, and shading.
  // ---- Lock ----------------------------------------------------------------------------------------------------------
  const finishDuration = 3;

  const STEP = 1 / 30; // the drive climbs base to apex one 30fps frame per row: the waiting helix, tightened fourfold
  const COMMIT = 0.25; // the stack travels between COMMIT and COMMIT + 1 half-turns: from face-on, one decisive half-turn;
  // mid-turn, it completes the turn it is already making
  const DRIVE = 0.4,
    DRIVE_PER = 0.6; // drive seconds = DRIVE + DRIVE_PER per half-turn travelled: a short remainder snaps in
  const CATCH = 2.1; // rad/s each slice carries into the face-on detent; sets a ~5 degree overshoot
  const SEAT = 0.4; // contact to rest: one critically damped lobe, x(1 - x)^3, flat to the third derivative at rest
  const LET_GO = 0.35; // the waiting loop's own sheen, glow and drag hand over to the drive's
  const RISE = 0.5; // growth and field reveal complete, only relevant if sign-in lands during the entrance
  const SPEC = 1; // bevel sheen at peak turn speed
  const WARM = 0.5; // field energy around the mark at peak turn speed: the faint field at most ~1.7x, never a flash
  const WAKE = 0.9; // field drag the turn pulls behind it, in radians per half-turn travelled; lands exactly at contact
  const INK_AT = 0.3,
    INK_LEN = 0.4; // wordmark completion if the finish starts before it has typed in
  const PEAK_N = 60 * 0.4 ** 2 * 0.6 ** 3;

  // Drive velocity basis on s in [0, 1]: A carries the waiting velocity out, B carries the catch velocity in,
  // N is the unit-area push that peaks at s = .4 (quick to take hold, long to glide). All start with zero acceleration.
  const A = s => 1 - 6 * s * s + 8 * s ** 3 - 3 * s ** 4;
  const B = s => 4 * s ** 3 - 3 * s ** 4;
  const N = s => 60 * s * s * (1 - s) ** 3;
  const IA = s => s - 2 * s ** 3 + 2 * s ** 4 - 0.6 * s ** 5; // integrals; IA(1) = IB(1) = .4, IN(1) = 1
  const IB = s => s ** 4 - 0.6 * s ** 5;
  const IN = s => 20 * s ** 3 - 45 * s ** 4 + 36 * s ** 5 - 10 * s ** 6;

  const checkProgress = progress => {
    if (
      typeof progress !== 'number' ||
      !Number.isFinite(progress) ||
      progress < 0 ||
      progress > 1
    )
      throw new RangeError('progress must be a number from 0 to 1');
  };

  // The finish is planned once from the waiting pose: one shared travel and drive length for the whole stack,
  // a face-on target per slice that keeps every slice near that shared travel, and the push that lands it.
  function plan(time) {
    const rows = [];
    let sx = 0,
      sy = 0;
    for (let r = 0; r < ROWS; r++) {
      const a = rowAt(time, r),
        lead = (ROWS - 1 - r) * STEP,
        th = a.th + a.v * lead;
      rows.push({ a, lead, th });
      sx += Math.cos(2 * th);
      sy += Math.sin(2 * th);
    }
    // The half-turn symmetry makes pose an angle mod pi; the stack's mean pose decides how far the commit turn goes.
    const mean = Math.atan2(sy, sx) / 2;
    let travel = mean - Math.PI * Math.floor(mean / Math.PI);
    if (travel < COMMIT * Math.PI) travel += Math.PI;
    for (;;) {
      const drive = DRIVE + (DRIVE_PER * travel) / Math.PI;
      let forward = true;
      for (const row of rows) {
        row.target = Math.PI * Math.round((row.th - travel) / Math.PI);
        row.from = row.th - row.target;
        row.k = -row.from / drive - 0.4 * (row.a.v - CATCH);
        for (let i = 0; i <= 64 && forward; i++) {
          const s = i / 64;
          if (row.a.v * A(s) - CATCH * B(s) + row.k * N(s) > 0) forward = false;
        }
      }
      // Entrance-speed momentum can exceed the travel; turning a half-turn further keeps the drive forward, never a reversal.
      if (forward)
        return { rows, travel, drive, rest: (ROWS - 1) * STEP + drive + SEAT };
      travel += Math.PI;
    }
  }

  function poseAt(p, t) {
    const handover = smooth(clamp(t / LET_GO)),
      rise = smooth(clamp(t / RISE)),
      drive = p.drive;
    return p.rows.map(({ a, lead, target, from, k }) => {
      const tau = t - lead;
      if (tau >= drive + SEAT) return { ...restRow(), angle: target };
      let u,
        v,
        env = 0,
        wake = 0;
      if (tau < 0) {
        // Upper slices coast on their own waiting momentum until the climb reaches them.
        u = a.th + a.v * t - target;
        v = a.v;
      } else if (tau < drive) {
        const s = tau / drive;
        u = from + drive * (a.v * IA(s) - CATCH * IB(s) + k * IN(s));
        v = a.v * A(s) - CATCH * B(s) + k * N(s);
        env = N(s) / PEAK_N;
        wake = 16 * s * s * (1 - s) ** 2;
      } else {
        // Contact: the detent catches the slice; one small lobe past face-on, then still.
        const x = (tau - drive) / SEAT;
        u = -CATCH * SEAT * x * (1 - x) ** 3;
        v = -CATCH * (1 - x) ** 2 * (1 - 4 * x);
      }
      // Sheen and glow cross-fade from the loop's to the drive's, so neither steps; drag adds the wake to the loop's decay.
      // Waiting reach grows without bound but saturates visibility above 1.3, so it is capped at the rest value first.
      return {
        th: u,
        v,
        angle: target + u,
        g: lerp(a.g, 1, rise),
        e: lerp(a.e, WARM * env, handover),
        live: lerp(a.live, SPEC * env, handover),
        drag: a.drag * (1 - handover) - ((WAKE * p.travel) / Math.PI) * wake,
        reach: lerp(Math.min(a.reach, 9), 9, rise),
      };
    });
  }

  /** @returns {Array<Array<[string, number]>>} */
  function finishFrame(time, progress, width = 60, alignment = 'left') {
    checkTime(time);
    checkLayout(width, alignment);
    checkProgress(progress);
    if (progress === 0) return waitingFrame(time, width, alignment);
    const p = plan(time),
      t = progress * finishDuration;
    if (progress === 1 || t >= p.rest) return settledFrame(width, alignment);
    const label = labelAt(time);
    const mix = label.mix.map((m0, i) =>
      lerp(m0, 1, smooth(clamp((t - INK_AT - i * TYPE) / INK_LEN)))
    );
    return render(
      poseAt(p, t),
      mix,
      lerp(label.keep, 0, smooth(clamp(t / (INK_AT + INK_LEN)))),
      width,
      alignment
    );
  }
  return {
    waitingFrame,
    settledFrame,
    entrance,
    period,
    finishFrame,
    finishDuration,
  };
})();
// Auth handoff: the header lands, the terminal holds its breath, then the instructions arrive as ink, not motion.
// Time 0 is the last frame of the header entrance. Every value is foreground intensity for a whole line:
// 0 is the background colour, 1 is the line's own colour. Text never moves; only its ink changes.
// All marks fall on 30fps frame boundaries so a terminal port renders the same frames as the preview.
const BREATH = 0.3; // quiet after the wordmark lands, before anything new appears
const VISIT = 0.5; // Visit line, background to full ink
const LEAD = 0.2; // status line follows Visit, overlapping its second half
const STATUS = 0.6; // status line, slower and quieter: it is ambient, the URL is the instruction
const SPIN = BREATH + LEAD + STATUS / 2; // status reaches half ink (readable) as Visit reaches full ink; Ora starts here

const revealDuration = BREATH + LEAD + STATUS;

const clamp = n => Math.min(1, Math.max(0, n));
// Smoothstep: zero velocity at both ends, so ink leaves the background and lands on its colour without a visible step.
const ramp = (time, start, length) => {
  const s = clamp((time - start) / length);
  return s * s * (3 - 2 * s);
};

function revealFrame(time, reduced = false) {
  if (typeof time !== 'number' || !Number.isFinite(time))
    throw new TypeError('time must be a finite number of seconds');
  if (typeof reduced !== 'boolean')
    throw new TypeError('reduced must be a boolean');
  if (reduced) return { visit: 1, status: 1, spinner: false, ready: true };
  if (time >= revealDuration)
    return { visit: 1, status: 1, spinner: true, ready: true };
  return {
    visit: ramp(time, BREATH, VISIT),
    status: ramp(time, BREATH + LEAD, STATUS),
    spinner: time >= SPIN,
    ready: false,
  };
}

export {
  waitingFrame,
  settledFrame,
  entrance,
  period,
  finishFrame,
  finishDuration,
  revealFrame,
  revealDuration,
};
