/* global __dirname */
// Build a public, indexable site separately from the signed-in web app.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');
const { playPackage } = require('./play-config.cjs');
const courses = require('../../web/landing/courses.json');

const githubPages = process.argv.includes('--github-pages');
const origin = githubPages ? 'https://joinclu.app' : 'https://clu.expo.app';
const appOrigin = 'https://app.joinclu.app';
const countUrl = 'https://ncinkovzwdwkxphkohzl.supabase.co/rest/v1/rpc/ios_launch_count';
const publicPagePolicy = `default-src 'none'; base-uri 'none'; object-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src ${countUrl}; form-action ${appOrigin}`;
const privacyMeta = `<meta http-equiv="Content-Security-Policy" content="${publicPagePolicy}"><meta name="referrer" content="no-referrer">`;
const directory = appOrigin + '/courses/review-directory';
const source = path.resolve(__dirname, '../../web/landing');
const output = path.resolve(__dirname, '../../.expo', githubPages ? 'clu-pages' : 'clu-landing');
const assetsRoot = githubPages ? output : path.join(output, 'client');
const pagesRoot = githubPages ? output : path.join(output, 'server');
const playUrl = 'https://play.google.com/store/apps/details?id=' + playPackage;
const playIsLive = process.argv.includes('--play-store');
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const guidePath = code => '/sfu-course-reviews/' + code.toLowerCase().replace(' ', '-');
const routes = [];

fs.mkdirSync(assetsRoot, { recursive: true });
fs.cpSync(path.join(source, 'assets'), path.join(assetsRoot, 'assets'), { recursive: true });
const tabArt = path.resolve(__dirname, '../../src/assets/images/tab-raccoons');
const mascotAssets = path.join(assetsRoot, 'assets/mascots');
fs.mkdirSync(mascotAssets, { recursive: true });
for (const pose of ['home', 'courses', 'requests']) {
  for (const state of ['rest', 'loop']) {
    const name = pose + '-' + state + '.webp';
    fs.copyFileSync(path.join(tabArt, name), path.join(mascotAssets, name));
  }
}
const assetUrls = {};
for (const asset of ['landing.css', 'landing.js']) {
  const contents = fs.readFileSync(path.join(source, asset));
  fs.writeFileSync(path.join(assetsRoot, asset), contents);
  const revision = createHash('sha256').update(contents).digest('hex').slice(0, 12);
  assetUrls[asset] = '/' + asset + '?v=' + revision;
}

const androidAccess = playIsLive
  ? `<a href="${playUrl}">Get Clu on Google Play</a>`
  : '<span>Google Play release pending</span>';

function page({ route, title, description, body }) {
  const canonical = origin + route;
  const home = route === '/';
  const footer = `<footer class="frame foot"${home ? ' id="get-clu"' : ''}><span>Clu is an independent student project.</span>${home ? androidAccess : ''}</footer>`;
  const schema = home ? {
    '@context': 'https://schema.org', '@type': 'WebSite', name: 'Clu', url: canonical, description,
  } : {
    '@context': 'https://schema.org', '@type': 'WebPage', name: title, url: canonical, description, isPartOf: { '@type': 'WebSite', name: 'Clu', url: origin + '/' },
  };
  const file = home ? 'index.html' : route.slice(1) + (githubPages ? '/index.html' : '.html');
  const html = `<!doctype html>
<html lang="en-CA"><head>
<meta charset="utf-8">
${privacyMeta}
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(title)}</title><meta name="description" content="${escape(description)}">
<link rel="canonical" href="${canonical}"><link rel="icon" type="image/png" href="/assets/clu.png">
<meta name="theme-color" content="#faf8f1">
<meta property="og:type" content="website"><meta property="og:site_name" content="Clu"><meta property="og:locale" content="en_CA">
<meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${canonical}">
<meta property="og:image" content="${origin}/assets/clu-flip-side-social.jpg"><meta property="og:image:alt" content="Lend a hand. Clu’s raccoon and blue eagle high-five."><meta name="twitter:card" content="summary_large_image">
<link rel="preload" href="/assets/dm-sans.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${assetUrls['landing.css']}">
<script type="application/ld+json">${JSON.stringify(schema).replaceAll('<','\\u003c')}</script>
${home ? `<script defer src="${assetUrls['landing.js']}"></script>` : ''}
</head><body><a class="skip" href="#main">Skip to content</a>${body}${footer}</body></html>`;
  const destination = path.join(pagesRoot, file);
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  fs.writeFileSync(destination, html);
  routes.push({ file, page: home ? '/index' : route, namedRegex: home ? '^/$' : '^' + route + '/?$', routeKeys: {} });
}

const home = fs.readFileSync(path.join(source, 'index.html'), 'utf8')
  .replaceAll('{{appOrigin}}', appOrigin)
  .replace('{{courseLinks}}', courses.map(({code, title}) => `<li><a href="${guidePath(code)}"><b>${escape(code)}</b><span>${escape(title)}</span><i aria-hidden="true"></i></a></li>`).join('\n'));
page({ route: '/', title: 'Clu | Connecting students through social currency', description: 'Earn points helping a classmate, then spend them on a favour from someone else. Meet classmates, read course reviews, and exchange help on campus with Clu.', body: home });
for (const course of courses) {
  const [subject, number] = course.code.toLowerCase().split(' ');
  const official = 'https://www.sfu.ca/students/calendar/2026/fall/courses/' + subject + '/' + number + '.html';
  const appUrl = appOrigin + '/courses/reviews?' + new URLSearchParams({ code: course.code });
  const body = `<header class="mast frame"><a class="brand" href="/" aria-label="Clu home"><img src="/assets/clu.png" width="44" height="44" alt=""><span>Clu</span></a><a class="utility" href="${directory}">All course reviews</a></header>
<main id="main" class="guide frame"><a class="back" href="/#course-reviews">Back to the course guide</a>
<h1>${course.code} <em>Course Reviews</em></h1>
<h2>${escape(course.title)}</h2><p>${escape(course.summary)}</p>
<p class="source"><a href="${official}">SFU Calendar course description</a></p>
<a class="button primary" href="${appUrl}">Open ${course.code} reviews</a>
<p>Sign in to read student feedback or add your experience from a past term. Reviews are anonymous to other students.</p>
<h2>What would you tell the next student?</h2><ul>${course.questions.map(q => '<li>' + escape(q) + '</li>').join('')}</ul></main>`;
  page({ route: guidePath(course.code), title: `${course.code} SFU Course Reviews | ${course.title} | Clu`, description: `Explore ${course.code} at SFU. ${course.summary.split('. ')[0]}. Open Clu for student reviews of workload and difficulty.`, body });
}
const publicPaths = ['/', ...courses.map(course => guidePath(course.code))];
fs.writeFileSync(path.join(assetsRoot, 'sitemap.xml'), '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + publicPaths.map(route => '  <url><loc>' + origin + route + '</loc></url>').join('\n') + '\n</urlset>\n');
fs.writeFileSync(path.join(assetsRoot, 'robots.txt'), 'User-agent: *\nAllow: /\nSitemap: ' + origin + '/sitemap.xml\n');
const missingFile = githubPages ? '404.html' : '+not-found.html';
fs.writeFileSync(path.join(pagesRoot, missingFile), `<!doctype html><html lang="en-CA"><head><meta charset="utf-8">
${privacyMeta}
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Page missing | Clu</title><link rel="stylesheet" href="/landing.css"></head>
<body><main class="guide frame"><h1>Page missing.</h1><p>This link may be out of date.</p><a class="button primary" href="/">Back to Clu</a></main></body></html>`);
if (githubPages) {
  fs.writeFileSync(path.join(output, 'CNAME'), 'joinclu.app\n');
  fs.writeFileSync(path.join(output, '.nojekyll'), '');
} else {
  const manifest = {
    version: 1, apiRoutes: [], htmlRoutes: routes,
    notFoundRoutes: [{file: missingFile, page: '/+not-found', namedRegex: '^/.*$', routeKeys: {}}],
    redirects: [], rewrites: [], headers: {
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': publicPagePolicy + "; frame-ancestors 'none'",
      'X-Frame-Options': 'DENY',
    },
  };
  fs.mkdirSync(path.join(pagesRoot, '_expo'), { recursive: true });
  fs.writeFileSync(path.join(pagesRoot, '_expo/routes.json'), JSON.stringify(manifest));
}
console.log('Wrote ' + routes.length + ' public pages to ' + output);
