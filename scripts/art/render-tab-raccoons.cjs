/* global __dirname, Buffer */
// Run with Node after npm ci. Pass scene names to rebuild just those loops.
// Pillow (python -m pip install Pillow) encodes the WebP files.
// Coordinates below are in pixels of the original 320px illustrations.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { PNG } = require('pngjs');

const art = path.resolve(__dirname, '../../src/assets/images/tab-raccoons');
const size = 320;
const playbackSize = 256;
const grid = 4;
const frameMs = 60;
const radians = Math.PI / 180;

function ease(lo, hi, value) {
  const t = Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
  return t * t * (3 - 2 * t);
}

// Ease between the drawn poses. Spacing allows an anticipation, a gesture and a hold.
function phrase(t, keys) {
  for (let i = 1; i < keys.length; i++) {
    const [end, to] = keys[i];
    const [start, from] = keys[i - 1];
    if (t <= end) return from + (to - from) * ease(start, end, t);
  }
  return keys[keys.length - 1][1];
}

const gestures = {
  home:     [[0, 0], [.10, -.14], [.22, 1], [.34, -.18], [.46, .76], [.59, -.10], [.73, 0], [1, 0]],
  courses:  [[0, 0], [.13, -.16], [.36, 1], [.46, .96], [.67, -.20], [.85, 0], [1, 0]],
  requests: [[0, 0], [.12, -.20], [.37, 1], [.53, .94], [.75, 0], [1, 0]],
  referral: [[0, 0], [.12, -.26], [.29, 1], [.38, .82], [.49, .96], [.64, .96], [.85, 0], [1, 0]],
  messages: [[0, 0], [.13, -.24], [.20, 1], [.28, -.24], [.36, .84], [.45, 0], [.61, 0], [.71, .70], [.83, 0], [1, 0]],
  profile:  [[0, 0], [.13, -.12], [.41, 1], [.55, .98], [.83, -.08], [.96, 0], [1, 0]],
};

function movement(scene, t, gestureLayer = false) {
  const action = phrase(t, gestures[scene]);
  const follow = phrase(Math.max(0, t - .055), gestures[scene]);
  const breath = .5 - .5 * Math.cos(2 * Math.PI * t);
  const tailBeat = Math.sin(2 * Math.PI * t) * breath;
  const nod = { home: -2.8, courses: 5.2, requests: -3.5, referral: -5, messages: 2.3, profile: 4.5 }[scene];

  return function displace(x, y) {
    let dx = 0, dy = 0;
    function turn(cx, cy, degrees, weight) {
      const a = degrees * radians * weight, s = Math.sin(a), c = Math.cos(a) - 1;
      dx += (x - cx) * c - (y - cy) * s;
      dy += (x - cx) * s + (y - cy) * c;
    }
    // Pose the isolated paw or cord first. The joint shares the body motion,
    // while the cheek and cap never receive the accessory's rotation.
    if (gestureLayer) {
      if (scene === 'home') {
        const fromElbow = Math.hypot(x - 247, y - 185);
        turn(247, 185, 13 * action, ease(27, 41, fromElbow));
      } else if (scene === 'courses') {
        const swing = -4.4 * action - 8 * (action - follow) - 1.5 * tailBeat;
        const fromPin = Math.hypot(x - 241, y - 50);
        turn(241, 50, swing, ease(3, 12, fromPin));
      }
      x += dx;
      y += dy;
    }
    const upper = 1 - ease(165, 275, y);
    const mirror = scene === 'profile' ? ease(216, 233, x) : 0;
    const head = (1 - ease(154, 198, y)) * (1 - mirror);
    dy -= 2.4 * breath * upper;
    turn(160, 255, -.75 * breath, upper);
    turn(157, 168, nod * follow, head);
    // The base stays seated as the tail tip follows the weight shift.
    const tail = (1 - ease(48, 105, x)) * ease(146, 195, y) * (1 - ease(254, 298, y));
    turn(105, 266, 4.4 * tailBeat, tail);
    if (scene === 'requests' || scene === 'referral') {
      const forearms = ease(159, 181, y) * (1 - ease(193, 239, y));
      const near = ease(137, 176, x) * (1 - ease(198, 218, x)) * forearms;
      const far = ease(208, 241, x) * forearms;
      dx += 3 * action * near + 4 * follow * far;
      const lift = scene === 'referral' ? 11 : 6;
      dy -= lift * action * near + (lift + .5) * follow * far;
    } else if (scene === 'messages') {
      const fingertip = ease(151, 196, x) * (1 - ease(208, 225, x)) *
        ease(162, 179, y) * (1 - ease(200, 230, y));
      dx += 4.5 * action * fingertip;
      dy += 3 * action * fingertip;
      turn(239, 216, 1.8 * follow, ease(208, 230, x) * ease(149, 164, y) * (1 - ease(220, 242, y)));
    } else if (scene === 'profile') {
      const arm = mirror * (1 - ease(225, 253, y));
      // Let the mirror tip out before the face follows into the opened space.
      // Opposing rotations here would squeeze the gap between glass and cheek.
      turn(210, 212, 4.3 * action, arm);
      dy -= 2 * action * arm;
    }
    return [dx, dy];
  };
}

function readPose(scene) {
  const read = part => PNG.sync.read(fs.readFileSync(path.join(art, scene + '-' + part + '.png')));
  const body = read('body'), limb = read('moving');
  if ([body, limb].some(image => image.width !== size || image.height !== size)) throw Error('Unexpected canvas size');
  if (scene === 'home' || scene === 'courses') {
    return [body, limb].map(({ data }) => {
      const pixels = new Float32Array(data.length);
      for (let i = 0; i < data.length; i += 4) {
        pixels[i + 3] = data[i + 3];
        for (let c = 0; c < 3; c++) pixels[i + c] = data[i + c] * data[i + 3] / 255;
      }
      return pixels;
    });
  }
  const pixels = new Float32Array(size * size * 4);
  for (let i = 0; i < pixels.length; i += 4) {
    const front = limb.data[i + 3] / 255;
    const back = body.data[i + 3] / 255 * (1 - front);
    pixels[i + 3] = 255 * (front + back);
    for (let c = 0; c < 3; c++) pixels[i + c] = limb.data[i + c] * front + body.data[i + c] * back;
  }
  return [pixels];
}

function makeSampler(source, displace) {
  // Invert the pose on a fine mesh, then interpolate premultiplied RGBA so
  // translucent fur and scarf edges stay clean on either app background.
  const stride = size / grid + 1;
  const mesh = new Float32Array(stride * stride * 2);
  for (let row = 0; row < stride; row++) for (let col = 0; col < stride; col++) {
    const x = col * grid, y = row * grid, offset = (row * stride + col) * 2;
    let u = x, v = y;
    for (let step = 0; step < 18; step++) {
      const [dx, dy] = displace(u, v);
      const errorX = x - u - dx, errorY = y - v - dy;
      if (Math.abs(errorX) + Math.abs(errorY) < .006) break;
      u += .62 * errorX; v += .62 * errorY;
    }
    mesh[offset] = u; mesh[offset + 1] = v;
  }
  // Both triangles in every mesh cell must retain their orientation, or a fold
  // can double a feature even though the drawing still has one connected surface.
  function area(a, b, c) {
    return (mesh[b] - mesh[a]) * (mesh[c + 1] - mesh[a + 1]) -
      (mesh[b + 1] - mesh[a + 1]) * (mesh[c] - mesh[a]);
  }
  for (let row = 0; row < stride - 1; row++) for (let col = 0; col < stride - 1; col++) {
    const a = (row * stride + col) * 2, b = a + 2, c = a + stride * 2;
    if (area(a, b, c) <= 0 || area(b, c + 2, c) <= 0) throw Error('Folded animation mesh at ' + [col, row]);
  }
  function bilinear(arr, offset, across, down, tx, ty) {
    const top = arr[offset] * (1 - tx) + arr[offset + across] * tx;
    const bottom = arr[offset + down] * (1 - tx) + arr[offset + down + across] * tx;
    return top * (1 - ty) + bottom * ty;
  }
  return (x, y, rgba) => {
    const index = (Math.floor(y / grid) * stride + Math.floor(x / grid)) * 2;
    const lookup = channel => bilinear(mesh, index + channel, 2, stride * 2, x % grid / grid, y % grid / grid);
    const u = lookup(0), v = lookup(1), left = Math.floor(u), top = Math.floor(v);
    if (left < 0 || top < 0 || left >= size - 1 || top >= size - 1) {
      rgba.fill(0);
      return;
    }
    for (let c = 0; c < 4; c++) {
      rgba[c] = bilinear(source, (top * size + left) * 4 + c, 4, size * 4, u - left, v - top);
    }
  };
}

function composeFrame(samplers, outputSize) {
  const result = Buffer.alloc(outputSize * outputSize * 4);
  const body = [0, 0, 0, 0], foreground = [0, 0, 0, 0];
  for (let row = 0; row < outputSize; row++) for (let col = 0; col < outputSize; col++) {
    const x = (col + .5) * size / outputSize - .5, y = (row + .5) * size / outputSize - .5;
    samplers[0](x, y, body);
    for (let layer = 1; layer < samplers.length; layer++) {
      samplers[layer](x, y, foreground);
      const behind = 1 - foreground[3] / 255;
      for (let c = 0; c < 4; c++) body[c] = foreground[c] + body[c] * behind;
    }
    const alpha = body[3];
    const out = (row * outputSize + col) * 4;
    // The source scan has nearly opaque paper and faint noise in the cutout.
    // Snap those extremes so the encoder can reuse settled regions between frames.
    if (alpha < 5) continue;
    result[out + 3] = alpha >= 245 ? 255 : Math.round(alpha);
    for (let c = 0; c < 3; c++) result[out + c] = Math.round(body[c] * 255 / alpha);
  }
  return result;
}

// Pillow is only the WebP encoder. No image or Python dependency ships in the app.
const encode = `
import sys
from PIL import Image
name, size, ms = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
frames = []
while data := sys.stdin.buffer.read(size * size * 4):
    frames.append(Image.frombytes("RGBA", (size, size), data))
frames[0].save(name + "-rest.webp", lossless=True, method=5)
frames[0].save(name + "-loop.webp", save_all=True, append_images=frames[1:],
               duration=ms, loop=0, quality=72, method=4, minimize_size=True)
`;
function writeAnimation(prefix, frames, outputSize) {
  const run = spawnSync('python', ['-c', encode, prefix, String(outputSize), String(frameMs)], {
    input: Buffer.concat(frames), stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (run.error) throw run.error;
  if (run.status !== 0) throw Error('Could not encode ' + prefix);
}

const lengths = { home: 60, courses: 68, requests: 66, messages: 56, profile: 74 };
function renderScene(scene) {
  if (!Object.hasOwn(lengths, scene)) throw Error('Unknown scene: ' + scene);
  const length = lengths[scene], layers = readPose(scene);
  const frames = Array.from({ length }, (_, i) => composeFrame(
    layers.map((source, layer) => makeSampler(source, movement(scene, i / length, layer === 1))), playbackSize
  ));
  writeAnimation(path.join(art, scene), frames, playbackSize);
}

if (require.main === module) {
  const selected = process.argv.slice(2);
  for (const scene of selected.length ? selected : Object.keys(lengths)) renderScene(scene);
}

module.exports = { movement, readPose, makeSampler, composeFrame, writeAnimation };
