import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({ options: { base: { type: 'string' } } });
const baseUrl = new URL(values.base ?? process.env.UI_EXPLORER_URL ??
  `http://127.0.0.1:${process.env.UI_EXPLORER_PORT ?? 5194}`);
assert(
  baseUrl.protocol === 'http:' && baseUrl.hostname === '127.0.0.1' &&
  !baseUrl.username && !baseUrl.password,
  'Browser verification requires the loopback UI Explorer.',
);
const base = baseUrl.origin;
const explorer = base + '/ui-explorer/';
const api = base + '/__ui-explorer/';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));
const output = path.join(projectRoot, '.local', 'ui-explorer', 'evidence',
  new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(output, { recursive: true });
console.log('Browser evidence directory: ' + output);

const cli = process.env.AGENT_BROWSER_CLI ?? path.join(
  os.homedir(), 'AppData/Roaming/npm/node_modules/agent-browser/bin/agent-browser-win32-x64.exe',
);
const session = 'xprout-explorer-verify';
const deadline = Date.now() + 5 * 60_000;
const checks = [];
let usedBrowser = false;

function browser(...args) {
  if (args[0] !== 'close') {
    if (Date.now() > deadline) throw Error('Five-minute browser verification bound reached.');
    usedBrowser = true;
  }
  let stdout;
  let commandError;
  try {
    stdout = execFileSync(cli, ['--session', session, '--json', ...args], {
      encoding: 'utf8',
      timeout: 25_000,
      windowsHide: true,
      maxBuffer: 4_000_000,
    });
  } catch (error) {
    if (!error.stdout?.trim()) throw error;
    commandError = error;
    stdout = error.stdout;
  }
  let result;
  try {
    result = JSON.parse(stdout);
  } catch (error) {
    throw commandError ?? error;
  }
  if (!result.success) throw Error(result.error ?? `Browser command failed: ${args[0]}`);
  return result.data;
}

function read(expression) {
  return browser('eval', expression).result;
}

async function until(expression, description, timeout = 18_000) {
  const end = Date.now() + timeout;
  do {
    if (read(expression)) return;
    await new Promise(resolve => setTimeout(resolve, 250));
  } while (Date.now() < end);
  throw Error('Browser did not show ' + description);
}

function shot(name) {
  const filename = name + '.png';
  const target = path.join(output, filename);
  browser('screenshot', target);
  assert(fs.statSync(target).size > 0, `Missing screenshot: ${filename}`);
  return filename;
}

function record(name, details = {}) {
  checks.push({ name, ...details });
  fs.writeFileSync(path.join(output, 'browser.json'), JSON.stringify({ base, checks }, null, 2) + '\n');
  console.log('PASS ' + name);
}

async function getJson(endpoint) {
  const response = await fetch(api + endpoint, {
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  assert(response.ok, `UI Explorer returned HTTP ${response.status} for ${endpoint}`);
  return response.json();
}

const cardTitles = "[...document.querySelectorAll('.ux-card h2')].map(heading => heading.textContent)";
const compareFrames = "[...document.querySelectorAll('.ux-live-frame')]";
const search = 'input[aria-label="Search library"]';
const devices = [[1440, 900], [768, 1024], [390, 844]];

async function verifyComparison(label, param, value) {
  await until(`(() => {
    const frames = ${compareFrames};
    return frames.length === 3 && frames.every(frame => {
      const preview = frame.contentWindow;
      if (preview?.__UI_EXPLORER_ERROR__ != null) throw Error(String(preview.__UI_EXPLORER_ERROR__));
      if (preview?.__UI_EXPLORER_READY__ !== true || preview.document.fonts.status !== 'loaded') return false;
      const address = new URL(preview.location.href);
      return address.pathname === '/ui-explorer/preview.html' &&
        address.searchParams.get(${JSON.stringify(param)}) === ${JSON.stringify(value)} &&
        preview.document.body.innerText.trim().length > 0;
    });
  })()`, `${label} in three comparison frames`, 25_000);
  const dimensions = read(`${compareFrames}.map(({contentWindow: preview}) => [preview.innerWidth, preview.innerHeight])`);
  assert.deepEqual(dimensions, devices, `${label} preview viewport dimensions`);
  return dimensions;
}

try {
  const catalog = await getJson('catalog');
  assert.equal(catalog.name.toLowerCase(), 'xprout', 'The configured server must serve the Xprout catalog.');
  const screenFixtures = catalog.screens.filter(item => item.fixture);
  const componentFixtures = catalog.components.filter(item => item.fixture);
  const component = componentFixtures.find(item => /(?:^|\/)components\/ui\//.test(item.file)) ??
    componentFixtures[0];
  assert(screenFixtures.length > 0, 'Catalog needs a screen fixture.');
  assert(component, 'Catalog needs a shared component fixture.');
  assert(catalog.tokens.length > 0 && catalog.files.length > 0, 'Catalog needs tokens and source files.');
  record('Xprout catalog exposes screens, components, tokens and source files', {
    screens: catalog.screens.length,
    screenFixtures: screenFixtures.length,
    components: catalog.components.length,
    componentFixtures: componentFixtures.length,
    tokens: catalog.tokens.length,
    files: catalog.files.length,
  });

  browser('set', 'viewport', '1440', '1000');
  browser('open', explorer);
  await until(`(${cardTitles}).length === ${catalog.screens.length}`, 'the complete screen catalog');
  assert.equal(read('document.documentElement.scrollWidth > innerWidth'), false);
  await until("document.querySelector('.ux-thumbnail img.is-ready')?.naturalWidth > 0",
    'a rendered gallery thumbnail', 80_000);
  record('Desktop catalog displays a cached screenshot', { screenshot: shot('gallery-desktop') });

  const firstFixture = screenFixtures[0];
  browser('fill', search, firstFixture.file);
  await until(`(${cardTitles}).includes(${JSON.stringify(firstFixture.name)}) &&
    (${cardTitles}).length < ${catalog.screens.length}`, 'screen search results');
  browser('fill', search, 'no fixture should match this phrase');
  await until(`(${cardTitles}).length === 0`, 'the empty search results');
  browser('find', 'text', 'Clear filters', 'click');
  await until(`(${cardTitles}).length === ${catalog.screens.length}`, 'the reset catalog');
  record('Library search filters screens, reaches the empty state and clears its filter');

  const firstByGroup = new Map();
  const firstBySource = new Map();
  for (const item of screenFixtures) {
    if (!firstByGroup.has(item.group)) firstByGroup.set(item.group, item);
    if (!firstBySource.has(item.file)) firstBySource.set(item.file, item);
  }
  const comparisonFixtures = [...new Set([
    ...firstByGroup.values(), ...firstBySource.values(), ...screenFixtures,
  ])].slice(0, 3);
  for (const [index, item] of comparisonFixtures.entries()) {
    const scenario = item.scenario ?? item.id;
    browser('open', `${explorer}#screens/${encodeURIComponent(item.id)}`);
    const dimensions = await verifyComparison(item.name, 'scenario', scenario);
    record(`${item.name} renders at desktop, tablet and phone dimensions`, {
      group: item.group, scenario, dimensions, screenshot: shot('compare-' + (index + 1)),
    });
  }

  browser('open', explorer + '#components');
  await until("document.querySelector('h1')?.textContent === 'Components'", 'the components gallery');
  browser('fill', search, component.file);
  const componentCard = `button[title=${JSON.stringify(component.name + ' · ' + component.file)}]`;
  await until(`document.querySelector(${JSON.stringify(componentCard)}) !== null`, 'the shared component');
  browser('click', componentCard);
  const componentDimensions = await verifyComparison(component.name, 'name', component.name);
  record(`${component.name} renders at desktop, tablet and phone dimensions`, {
    dimensions: componentDimensions, screenshot: shot('compare-component'),
  });
  browser('click', 'button[aria-label="Edit source"]');
  await until("document.querySelector('#ux-source-text')?.value.length > 0", 'the loaded source editor');
  const source = await getJson('source?file=' + encodeURIComponent(component.file));
  assert.equal(read("document.querySelector('#ux-source-text').value"), source.content.replace(/\r\n?/g, '\n'));
  record(`Component search opens the original ${component.name} source`, {
    file: source.file, screenshot: shot('component-source'),
  });

  const fixtureUrl = new URL('preview.html', explorer);
  const scenario = firstFixture.scenario ?? firstFixture.id;
  fixtureUrl.searchParams.set('scenario', scenario);
  for (const [width, height] of devices) {
    browser('set', 'viewport', String(width), String(height));
    browser('open', fixtureUrl.href);
    await until(`(() => {
      if (window.__UI_EXPLORER_ERROR__ != null) throw Error(String(window.__UI_EXPLORER_ERROR__));
      return window.__UI_EXPLORER_READY__ === true && document.fonts.status === 'loaded' &&
        document.body.innerText.trim().length > 0;
    })()`, `${firstFixture.name} at ${width}px`);
    assert.deepEqual(read('[innerWidth, innerHeight]'), [width, height]);
    record(`Standalone ${firstFixture.name} at ${width}px`, {
      scenario, width, height, screenshot: shot('fixture-' + width),
    });
  }

  browser('open', explorer + '#screens');
  await until(`(${cardTitles}).length === ${catalog.screens.length}`, 'the mobile screen catalog');
  assert.equal(read('document.documentElement.scrollWidth > innerWidth'), false);
  record('Phone catalog fits its viewport', { screenshot: shot('gallery-phone') });
} catch (error) {
  fs.writeFileSync(path.join(output, 'browser-error.txt'), String(error) + '\n');
  if (usedBrowser) {
    try { shot('failure'); } catch { /* Preserve the original verification error. */ }
  }
  throw error;
} finally {
  if (usedBrowser) {
    try { browser('close'); } catch (error) { console.warn(String(error)); }
  }
}
