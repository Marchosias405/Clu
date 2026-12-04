/* global __dirname */
// Rebuild the landing illustration with the same painted paws and motion rig as the app.
const fs = require('node:fs');
const path = require('node:path');
const { PNG } = require('pngjs');
const { chromium } = require('playwright-core');
const { readPose, movement, makeSampler, composeFrame, writeAnimation } = require('./render-tab-raccoons.cjs');

const root = path.resolve(__dirname, '../..');
const landing = path.join(root, 'web/landing/assets');
const size = 320;

async function paintPlates() {
  const font = fs.readFileSync(path.join(landing, 'dm-serif-text-italic.woff2')).toString('base64');
  const fur = fs.readFileSync(path.join(root, 'src/assets/images/tab-raccoons/requests-moving.png')).toString('base64');
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    const page = await browser.newPage({ viewport: { width: size, height: size } });
    async function paint(markup) {
      await page.setContent(`<style>*{margin:0}svg{display:block}@font-face{font-family:CluSerif;src:url(data:font/woff2;base64,${font})}</style>
        <svg xmlns="http://www.w3.org/2000/svg" width="320" height="320" viewBox="0 0 320 320">${markup}</svg>`);
      await page.evaluate(async () => { await document.fonts.ready; });
      const { data } = PNG.sync.read(await page.screenshot({ omitBackground: true }));
      const pixels = new Float32Array(data.length);
      for (let i = 0; i < data.length; i += 4) {
        pixels[i + 3] = data[i + 3];
        for (let c = 0; c < 3; c++) pixels[i + c] = data[i + c] * data[i + 3] / 255;
      }
      return pixels;
    }
    const banner = await paint(`<defs><linearGradient id="cloth" x2=".9" y2="1" gradientUnits="objectBoundingBox">
      <stop stop-color="#a53e48"/><stop offset=".47" stop-color="#91303d"/><stop offset="1" stop-color="#762633"/></linearGradient></defs>
      <g transform="rotate(-3 206 198)" stroke-linejoin="round">
        <path d="M119 205 84 201 93 220 80 234 117 242 134 230Z M274 205 309 201 301 218 312 233 280 242 267 230Z" fill="#802d3a" stroke="#682835" stroke-width="1.4"/>
        <path d="M111 233 117 242 131 235 124 221Z M286 233 280 242 265 235 275 220Z" fill="#592531"/>
        <path d="M110 194 Q196 202 287 194 L285 237 Q197 249 112 237Z" fill="url(#cloth)" stroke="#672a34" stroke-width="1.4"/>
        <path d="M115 199 Q197 207 282 199 M117 233 Q197 243 280 233" fill="none" stroke="#e3b18d" stroke-width="1.1" stroke-dasharray="3 3.5" stroke-linecap="round"/>
        <text x="198" y="230" text-anchor="middle" font-family="CluSerif,serif" font-size="32" fill="#fff6de">50 points</text>
      </g>`);
    // Only the curled fingertips pass in front of the stitched edge.
    const fingertips = await paint(`<defs><clipPath id="grip">
      <path d="M156 181Q164 177 176 184C186 183 201 189 202 197Q204 207 190 210Q170 212 166 196Q154 194 156 181Z"/>
      <path d="M225 195Q229 185 244 183Q255 173 262 177Q269 182 257 192Q266 202 249 208Q224 216 225 195Z"/>
      </clipPath></defs><image width="320" height="320" clip-path="url(#grip)" href="data:image/png;base64,${fur}"/>`);
    return { banner, fingertips };
  } finally { await browser.close(); }
}

function holdBanner(pose) {
  const lx = 184, ly = 198, rx = 244, ry = 195;
  const [ldx, ldy] = pose(lx, ly), [rdx, rdy] = pose(rx, ry);
  const angle = Math.atan2(ry + rdy - ly - ldy, rx + rdx - lx - ldx) - Math.atan2(ry - ly, rx - lx);
  const sine = Math.sin(angle), cosine = Math.cos(angle) - 1;
  return (x, y) => {
    const u = x - (lx + rx) / 2, v = y - (ly + ry) / 2;
    return [(ldx + rdx) / 2 + u * cosine - v * sine, (ldy + rdy) / 2 + u * sine + v * cosine];
  };
}

function glints(t) {
  const stars = [[92, 165, .22, 6.5], [287, 152, .30, 8]].map(([x, y, start, r]) => {
    const progress = Math.min(1, Math.max(0, (t - start) / .33));
    return { x, y: y - 5 * progress, radius: r * Math.sin(Math.PI * progress) ** 2 };
  });
  return (x, y, rgba) => {
    rgba.fill(0);
    for (const star of stars) {
      const u = Math.abs(x - star.x), v = Math.abs(y - star.y);
      if (star.radius < .3 || u >= star.radius || v >= star.radius) continue;
      const distance = (Math.sqrt(u / .77) + Math.sqrt(v)) ** 2;
      const a = Math.min(1, Math.max(0, star.radius - distance));
      if (a > 0) { rgba[0] = 211 * a; rgba[1] = 145 * a; rgba[2] = 63 * a; rgba[3] = 255 * a; }
    }
  };
}

async function render() {
  const { banner, fingertips } = await paintPlates();
  const [body] = readPose('requests');
  const frames = Array.from({ length: 78 }, (_, i) => {
    const t = i / 78, pose = movement('referral', t);
    return composeFrame([makeSampler(body, pose), makeSampler(banner, holdBanner(pose)),
      makeSampler(fingertips, pose), glints(t)], size);
  });
  writeAnimation(path.join(landing, 'referral'), frames, size);
}

render().catch(error => { console.error(error); process.exitCode = 1; });
