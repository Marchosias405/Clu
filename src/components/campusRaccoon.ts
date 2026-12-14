// Coordinates are in a square stage. The foot line stays at y = 292 as the
// head, scarf and tail follow the weight transfer between the two feet.
export const STAGE = 360;
const { sin, cos, PI } = Math;
const ease = (x: number) => {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
};

// The canvas includes clear space beyond the cheek. Let that transparent
// margin pass behind the card so Clu can actually get close to the edge.
export function walkingDistance(width: number, height: number) {
  return Math.max(0, (width / height - 1) * STAGE + 62);
}

// A still version of the peek for people who prefer reduced motion.
export const greetingPose = {
  progress: 1, direction: 1, tailRoom: 1, turn: 0.65, gaze: 1, tilt: 0.07,
  eyes: 0, cover: 1, peek: 0.87, caught: 0, smile: 0,
  steps: 0, stride: 0, walking: 0, time: 0,
};
type Pose = typeof greetingPose;

export function walkingPose(seconds: number, distance: number): Pose {
  const count = 2 * Math.max(2, Math.round(distance / 122));
  const stop = 6;
  const strideTime = 0.32;
  const duration = (count + 1) * strideTime;
  const cycle = duration * 2 + stop + 1.6;
  const time = (seconds + 0.48) % cycle;
  // Gesture timings are relative to the stops, independent of screen width.
  const arrival = time - duration;
  const back = arrival - stop;
  const home = back - duration;
  const ramp = (t: number, start: number, length: number) => ease((t - start) / length);
  const atCard = (start: number, length: number) => ramp(arrival, start, length);
  const direction = 1 - 2 * ramp(back, -0.84, 0.8) + 2 * ramp(home, 0.71, 0.8);
  const returning = back >= 0;
  const t = returning ? back : time;
  // Start and stop over half a step each. Keep the middle steps at a
  // constant speed so the planted foot stays put on the paving.
  const elapsed = Math.min(t, duration) / strideTime;
  const remaining = Math.max(0, duration - t) / strideTime;
  const walking = ease(Math.min(elapsed, remaining));
  const steps = elapsed < 1 ? elapsed ** 2 / 2
    : remaining < 1 ? count - remaining ** 2 / 2 : elapsed - 0.5;
  const travel = steps / count;
  const progress = returning ? 1 - travel : travel;

  // He looks up, shields his eyes, peeks through one eye, then catches
  // the viewer's gaze. The eyes lead the head, which leads the turn away.
  const lookUp = atCard(-0.42, 0.62) - atCard(0.57, 0.53);
  const cover = atCard(0.45, 0.84) - atCard(4.24, 0.84);
  const squint = atCard(0.87, 0.24) - atCard(3.22, 0.21);
  const peek = atCard(1.78, 0.62) - 0.15 * atCard(2.43, 0.25)
    + 0.15 * atCard(2.95, 0.3) - atCard(4.95, 0.2);
  const smile = atCard(3.24, 0.25) - atCard(5.05, 0.3);
  const caught = atCard(3.31, 0.13) - atCard(3.9, 0.23);
  const turn = 1 - 0.35 * atCard(0.65, 0.55) - 0.65 * atCard(3.03, 0.42)
    - ramp(back, -0.96, 0.78) + 2 * ramp(home, 0.59, 0.78);
  const gaze = 1 - atCard(2.86, 0.3) - ramp(back, -1.08, 0.53) + 2 * ramp(home, 0.47, 0.55);
  const blink = (at: number) => ease(Math.abs(time - at) / 0.105);
  return {
    progress, direction, turn, gaze, walking, cover, peek, smile, caught,
    time: seconds, steps, stride: distance / count,
    // Tuck the striped tail in until there's space for it behind him.
    tailRoom: 1 - 0.43 * Math.max(0, -direction) * (1 - ease(distance * (1 - progress) / 93)),
    tilt: -0.23 * lookUp + 0.07 * squint - 0.14 * smile + 0.027 * sin(seconds * 3),
    eyes: Math.min(1 - squint, blink(0.83), blink(duration + 4.84), blink(cycle - 1.38)),
  };
}

type Canvas = CanvasRenderingContext2D;
const ink = '#402923';
const fur = '#b28f76';
const cream = '#ffebc9';
const mask = '#493029';
const palm = '#604035';
const pawLine = '#f7cba2';

// Reuse the fixed outlines across frames. Variable curves such as the legs
// are passed in as Path2D objects so they never accumulate in the cache.
const outlines = new Map<string, Path2D>();
function outline(d: string) {
  let shape = outlines.get(d);
  if (!shape) {
    shape = new Path2D(d);
    outlines.set(d, shape);
  }
  return shape;
}

function brushes(ctx: Canvas) {
  function path(d: string | Path2D, fill: string, stroke = ink, width = 2) {
    const shape = typeof d === 'string' ? outline(d) : d;
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill(shape);
    }
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width * 1.32;
      ctx.stroke(shape);
    }
    return shape;
  }
  function ellipse(x: number, y: number, rx: number, ry: number, fill: string | CanvasGradient) {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, 0, 0, 2 * PI);
    ctx.fill();
  }
  return { path, ellipse };
}

function head(ctx: Canvas, pose: Pose) {
  const { path, ellipse } = brushes(ctx);
  const { turn, gaze, eyes } = pose;
  const up = Math.max(0, -pose.tilt * turn * 36);
  // Ears, crown and tufts framing the cheeks.
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(-turn * 5, 0);
    ctx.scale(side, 1);
    ctx.translate(54, 45);
    ctx.rotate(0.08 * sin(pose.time * 4 + side) + side * turn * 0.12);
    path('M-25 -3 Q-2 -46 18 -36 C34 -28 32 13 15 28 Z', cream, ink, 2.6);
    path('M-16 1 Q4 -33 13 -26 Q27 -19 12 20Z', mask, ink);
    path('M-4 4 Q6 -14 15 -13 L12 1 L16 -1 L10 16Z', '#bd7863', '');
    ctx.restore();
  }
  const hair = turn * 11;
  path(new Path2D(`M-89 90 C-62 89 -64 34 ${hair - 13} 27 L${hair - 8} 18 L${hair - 5} 24
    Q${hair + 10} 19 ${hair + 11} 11 Q${hair + 16} 19 ${hair + 10} 25
    C64 31 63 87 89 90 L85 101 L92 99 Q88 114 77 119 L84 119
    Q71 139 44 144 Q4 164 -43 145 Q-72 139 -84 119 L-77 119
    Q-89 111 -92 99 L-85 101Z`), fur, ink, 2.8);
  // The far eye and mask narrow as the muzzle turns towards the form.
  for (const side of [-1, 1]) {
    const yaw = turn * side;
    ctx.save();
    ctx.translate(turn * 22, -up);
    ctx.scale(side * (1 - yaw * 0.255), 1);
    path('M-2 116 C3 91 11 52 37 57 C57 60 61 88 86 94 L79 100 L87 101 Q82 113 69 117 L78 118 Q66 135 41 140 Q22 151 -2 149Z',
      cream, '');
    path('M8 112 C12 90 19 73 33 74 C48 74 52 95 76 100 L68 104 L74 105 L61 112 L66 113 Q37 134 8 112Z',
      mask, '');
    path('M17 69 Q25 51 40 66 Q27 60 17 69', ink, '');
    ctx.save();
    ctx.translate(30, 98);
    if (pose.cover > 0.65 && side === 1 && eyes < 0.24) {
      if (pose.peek > 0.12) {
        const gap = pose.peek * 11;
        ctx.beginPath();
        ctx.moveTo(-14, 0);
        ctx.quadraticCurveTo(1, -gap, 15, -2);
        ctx.quadraticCurveTo(2, gap, -14, 0);
        ctx.clip();
        ellipse(0, 0, 16, 14, '#fff6da');
        ellipse(gaze * 5, 0, 7.7, 10, '#29191b');
        ellipse(gaze * 5 - 3, -1.5, 2, 2, '#ffffff');
      } else {
        path('M12 -7 Q-1 -5 -11 2 Q3 0 12 5', '', cream, 3.6);
      }
    } else if (eyes < 0.24) {
      path('M-12 2 Q0 -9 12 2', '', '#ffebc9', 4);
    } else {
      ctx.scale(1, eyes);
      ellipse(0, 0, 13.7, 15.9, '#fff3d7');
      const look = side * (gaze * 6 - turn * 2.6) - 1.8;
      ctx.translate(look, 1 - up * 0.37);
      ellipse(0, 0, 10.2, 13, '#29191b');
      ellipse(0, 6.5, 6.8, 4.1, '#673d2c');
      ellipse(-3.6 * side, -6.1, 3.6, 3.6, '#fffef1');
      ellipse(4 * side, 2.4, 1.7, 1.7, '#fffdf1');
    }
    ctx.restore();
    ellipse(48, 124, 10, 4.8, '#f59f83');
    path('M43 126l3 -4 M49 126l3 -4', '', '#cc6751', 1.1);
    ctx.restore();
  }
  ctx.save();
  ctx.translate(turn * 34, 121 - up);
  ellipse(0, 5, 28, 20.5, cream);
  path('M-11 -5 C-10 -13 11 -13 11 -5 Q9 3 0 4 Q-9 3 -11 -5Z', '#29191b', '', 1);
  ellipse(-3, -7, 3.6, 1.5, '#a5795d');
  if (pose.cover > 0.6 && turn > 0.28) {
    path('M-11 7 Q-7 13 0 7 Q5 13 11 7', '', ink, 2);
    ctx.restore();
    return;
  }
  const smile = 16 + 4 * pose.smile - 4 * Math.abs(turn);
  path(new Path2D(`M-13 7 Q0 12 13 7 Q10 ${smile + 4} 0 ${smile + 4} Q-8 ${smile + 4} -13 7Z`), '#29191b', ink, 1.4);
  path(new Path2D(`M-7 ${smile - 2} Q0 ${smile - 7} 7 ${smile - 2} Q1 ${smile + 7} -7 ${smile - 2}`), '#fb8671', '');
  path('M-16 5 Q-11 11 0 7 Q10 11 16 5', '', ink, 2.1);
  ctx.restore();
}

function tail(ctx: Canvas, pose: Pose) {
  const { path } = brushes(ctx);
  ctx.save();
  ctx.translate(-23 * pose.direction, 233);
  ctx.scale(pose.direction * pose.tailRoom, 1);
  ctx.rotate(0.12 * sin(pose.time * 2.75) + pose.walking * 0.065 * sin(pose.steps * PI));
  const shape = path('M18 12 C-25 51 -136 -4 -131 -85 C-127 -143 -66 -137 -50 -84 Q-44 -64 -46 -48 C-47 -16 -24 -11 8 -19Z',
    fur, ink, 3);
  ctx.clip(shape);
  path('M-146 -80 Q-100 -129 -43 -89 L-57 -147 L-150 -141Z M-136 -40 Q-93 -91 -36 -63 L-39 -33 Q-95 -58 -130 -9Z M-100 13 Q-85 -27 -33 -27 L-15 -8 Q-58 -6 -65 39Z M-39 34 Q-35 -6 4 -8 L32 16Z',
    '#492e29', '');
  ctx.restore();
}

function scarf(ctx: Canvas, pose: Pose) {
  const { path } = brushes(ctx);
  ctx.save();
  ctx.translate(-27 * pose.direction, 166);
  ctx.scale(pose.direction, 1);
  ctx.rotate(0.12 * sin(pose.time * 3) + pose.walking * (0.35 + 0.13 * cos(pose.steps * 2 * PI)));
  for (const angle of [0.22, -0.18]) {
    ctx.save();
    ctx.rotate(angle);
    path('M-9 -7 Q-27 30 -53 49 L-27 65 Q-1 42 10 -4Z', '#d73c2a');
    path('M-51 49l-5 9 M-46 52l-5 9 M-40 56l-5 9 M-34 59l-5 9 M-28 62l-5 9', '', '#93231f', 4);
    path('M-47 44l23 14 M-44 40l23 14', '', '#ffb276', 2);
    ctx.restore();
  }
  ctx.restore();
  path('M-49 141 C-64 146 -67 154 -61 163 C-66 181 -38 187 -14 183 Q6 180 24 185 C65 189 69 167 62 158 Q65 147 52 138Z',
    '#d73c2a', '#93231f', 2.5);
  path('M-59 163 C-22 144 -1 169 44 166 Q56 166 61 159 M-54 177 Q-26 161 11 174', '', '#93231f', 2);
}

function foot(ctx: Canvas, pose: Pose, side: number, bob: number) {
  const { path } = brushes(ctx);
  const phase = (pose.steps + (side === 1 ? 1 : 0)) % 2;
  // Match the planted foot's velocity at both ends of the swing.
  const swing = Math.max(0, phase - 1);
  const lift = sin(swing * PI) ** 2 * pose.walking;
  const slide = 0.5 - phase + 2 * ease(swing);
  const offset = (slide * pose.stride * pose.direction - side * 18) * pose.walking;
  const y = 280 - lift * 18;
  ctx.save();
  ctx.translate(side * 26, 0);
  path(new Path2D(`M-21 ${224 + bob} Q-25 ${254 + bob} ${offset - 16} ${y + 1}
    L${offset + 14} ${y + 1} Q25 ${270 + bob} 22 ${221 + bob}`),
    fur);
  ctx.translate(offset, y);
  ctx.scale(side, 1);
  ctx.rotate(-side * pose.direction * lift * 0.2);
  path('M-20 7 Q-20 -14 1 -13 Q22 -13 23 5 Q24 12 0 12 Q-20 12 -20 7Z', '#52352c');
  path('M6 9 Q8 2 3 -3 M15 8 Q17 1 12 -2', '', '#c3926b', 1.9);
  ctx.restore();
}

function arm(ctx: Canvas, pose: Pose, side: number) {
  const { path } = brushes(ctx);
  const { cover, turn, tilt, peek } = pose;
  const raise = side < 0 ? cover : 0;
  ctx.save();
  ctx.translate(side * 40, 180);
  let length = 54;
  if (raise) {
    // Track the near eye through the same head rotation as the muzzle.
    // The wrist slips down to the cheek as Clu turns to the viewer.
    const x = -30 + 36.65 * turn;
    const y = -43 + Math.min(0, tilt * turn * 36);
    const dx = 40 + 7 * turn + cos(tilt) * x - sin(tilt) * y - 16 - 10 * peek - 10 * (1 - turn);
    const dy = 39 - sin(tilt) * x - cos(tilt) * y - 22 - 9 * peek - 14 * (1 - turn);
    const angle = PI + Math.atan2(dx, dy);
    ctx.rotate(0.12 + (angle - 0.12) * raise);
    length += raise * (Math.hypot(dx, dy) - length);
  } else {
    ctx.rotate(-side * (0.12 + pose.walking * pose.direction * cos(pose.steps * PI) * 0.76));
  }
  const bend = 25 * raise;
  path(new Path2D(`M-15 0 Q${bend - 20} ${length * 0.5} -15 ${length + 5}
    L16 ${length + 5} Q${bend + 23} ${length * 0.68} 14 0 Q8 -8 -15 0Z`), fur);
  ctx.translate(0, length);
  const open = ease((raise - 0.04) / 0.22);
  const opacity = ctx.globalAlpha;
  if (open < 1) {
    ctx.globalAlpha = opacity * (1 - open);
    path('M-14 -4 C-12 -14 12 -14 15 -4 C21 10 13 23 0 23 C-14 23 -21 9 -14 -4Z', '#52352c');
    path('M-6 19l-1 -7 M3 20l-1 -7', '', '#c3926b', 1.7);
  }
  if (open > 0) {
    ctx.globalAlpha = opacity * open;
    ctx.rotate(0.36 * raise);
    const spread = 0.58 + 0.42 * raise;
    ctx.scale(spread, spread);
    const paw = 'M-19 3 Q-12 -8 7 -6 Q18 -5 21 9 C28 18 26 34 18 36 Q13 38 10 35 C8 49 -5 50 -8 40 C-16 48 -25 38 -22 29 C-33 32 -32 16 -19 3Z';
    path(paw, palm, cream, 5 * raise);
    path(paw, '', ink);
    path('M10 35l-1 -12 M-8 40l1 -14 M-22 29l4 -8', '', pawLine, 1.8);
  }
  ctx.restore();
}

export function drawRaccoon(ctx: Canvas, pose: Pose) {
  const { path, ellipse } = brushes(ctx);
  const { time, steps, walking, turn } = pose;
  const bob = -walking * 8 * sin(steps * PI) ** 2 + 1.8 * sin(time * 3);
  ctx.clearRect(0, 0, STAGE, STAGE);
  ctx.save();
  ctx.lineCap = ctx.lineJoin = 'round';
  ctx.translate(STAGE / 2, 29);
  ctx.save();
  ctx.translate(5, 291);
  ctx.scale(1, 0.14);
  const shadow = ctx.createRadialGradient(0, 0, 14, 0, 0, 114);
  shadow.addColorStop(0, '#5a2c1f38');
  shadow.addColorStop(1, '#50242700');
  ellipse(0, 0, 115, 115, shadow);
  ctx.restore();
  foot(ctx, pose, 1, bob);
  foot(ctx, pose, -1, bob);
  ctx.translate(0, bob);
  tail(ctx, pose);
  const farSide = pose.direction >= 0 ? 1 : -1;
  if (walking) arm(ctx, pose, farSide);
  path('M-39 161 C-48 180 -71 234 -40 253 C-23 267 24 267 41 249 C65 223 48 178 37 160Z',
    fur, ink, 2.8);
  ctx.save();
  ctx.translate(turn * 12, 0);
  ctx.scale(1 - 0.14 * Math.abs(turn), 1);
  path('M-17 172 Q-31 191 -33 207 L-28 203 Q-39 218 -38 230 L-33 225 Q-37 250 -12 258 Q35 268 36 226 L39 229 Q40 208 24 187 L29 190 L17 172Z',
    cream, '');
  ctx.restore();
  if (walking < 1) {
    ctx.save();
    ctx.globalAlpha = 1 - walking;
    arm(ctx, pose, farSide);
    ctx.restore();
  }
  const inFront = ease(pose.cover / 0.25);
  if (inFront < 1) arm(ctx, pose, -farSide);
  scarf(ctx, pose);
  ctx.save();
  ctx.translate(7 * turn, 141);
  ctx.rotate(pose.tilt + walking * sin(steps * PI) * 0.04);
  ctx.translate(0, -141);
  head(ctx, pose);
  ctx.restore();
  if (inFront > 0) {
    ctx.save();
    ctx.globalAlpha = inFront;
    arm(ctx, pose, -1);
    ctx.restore();
  }
  if (pose.caught) {
    ctx.translate(96, 55);
    ctx.scale(pose.caught, pose.caught);
    path('M-3 -4 L1 -14 M3 1 L14 -4 M5 9 L13 11', '', '#99233a', 3.5);
  }
  ctx.restore();
}
