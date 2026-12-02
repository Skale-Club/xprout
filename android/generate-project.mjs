import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { loadInputs, localManifestIcons, newOutput, option, readJson, twaManifest, writeJson } from './lib.mjs';

const require = createRequire(import.meta.url);
const args = process.argv.slice(2);

function getCoreDirectory() {
  if (process.env.BUBBLEWRAP_CORE_DIR) return path.resolve(process.env.BUBBLEWRAP_CORE_DIR);
  try {
    return path.dirname(require.resolve('@bubblewrap/core/package.json'));
  } catch {
    const globalCore = path.join(process.env.APPDATA ?? '', 'npm/node_modules/@bubblewrap/cli/node_modules/@bubblewrap/core');
    if (fs.existsSync(path.join(globalCore, 'package.json'))) return path.resolve(globalCore);
    throw new Error('Install @bubblewrap/cli@1.27.0 or point BUBBLEWRAP_CORE_DIR to the installed @bubblewrap/core@1.27.0 directory.');
  }
}

try {
  const output = newOutput(option(args, '--out'));
  const { config, web } = loadInputs(option(args, '--config'));
  const icons = localManifestIcons(web);
  const manifest = twaManifest(config, web, icons);
  const coreDir = getCoreDirectory();
  const { version } = readJson(path.join(coreDir, 'package.json'));
  if (version !== '1.27.0') throw new Error(`Expected Bubblewrap Core 1.27.0. Found ${version}.`);

  const { TwaManifest } = require(path.join(coreDir, 'dist/lib/TwaManifest.js'));
  const { TwaGenerator } = require(path.join(coreDir, 'dist/lib/TwaGenerator.js'));
  const { fetchUtils } = require(path.join(coreDir, 'dist/lib/FetchUtils.js'));
  const { ConsoleLog } = require(path.join(coreDir, 'dist/lib/Log.js'));
  const resources = new Map([
    [manifest.iconUrl, { data: icons.any.png, type: 'image/png' }],
    [manifest.maskableIconUrl, { data: icons.maskable.png, type: 'image/png' }],
    [manifest.webManifestUrl, { data: JSON.stringify(web), type: 'application/manifest+json' }],
  ]);

  // Bubblewrap keeps production URLs in the wrapper while artwork is read from this checkout.
  fetchUtils.fetch = async (url) => {
    const resource = resources.get(String(url));
    if (!resource) throw new Error(`Unexpected Android generation resource: ${url}`);
    return new Response(resource.data, { headers: { 'Content-Type': resource.type } });
  };

  fs.mkdirSync(path.dirname(output), { recursive: true });
  fs.mkdirSync(output);
  await new TwaGenerator().createTwaProject(output, new TwaManifest(manifest), new ConsoleLog('Xprout', false));
  const gradle = fs.readFileSync(path.join(output, 'app/build.gradle'), 'utf8').replaceAll('\r\n', '\n');
  const compileSdk = Number(gradle.match(/\bcompileSdkVersion\s+(\d+)/)?.[1]);
  const androidManifest = fs.readFileSync(path.join(output, 'app/src/main/AndroidManifest.xml'), 'utf8');
  const targetSdk = Number(gradle.match(/\btargetSdkVersion\s+(\d+)/)?.[1]);
  const minSdk = Number(gradle.match(/\bminSdkVersion\s+(\d+)/)?.[1]);
  if (compileSdk !== config.targetSdkVersion || targetSdk !== config.targetSdkVersion || minSdk !== config.minSdkVersion) {
    throw new Error('Generated SDK versions do not match the release configuration.');
  }
  const expectedValues = [
    `applicationId "${config.packageId}"`, `versionCode ${config.appVersionCode}\n`,
    `versionName "${config.appVersionName}"`, `hostName: '${manifest.host}'`,
    `launchUrl: '${manifest.startUrl}'`, `'${manifest.webManifestUrl}'`,
  ];
  if (expectedValues.some((value) => !gradle.includes(value))) {
    throw new Error('Generated launcher metadata does not match the Xprout release configuration.');
  }
  if (androidManifest.includes('android.permission.POST_NOTIFICATIONS') || !gradle.includes('enableNotifications: false')) {
    throw new Error('Unexpected Android notification delegation.');
  }
  const launcherFile = path.join(output, 'app/src/main/java', ...config.packageId.split('.'), 'LauncherActivity.java');
  const launcher = fs.readFileSync(launcherFile, 'utf8');
  const launchPatch = fs.readFileSync(new URL('./launcher-play-mode.java.txt', import.meta.url), 'utf8').trimEnd();
  const originalReturn = '        return uri;';
  if (launcher.split(originalReturn).length !== 2) throw new Error('Unexpected Bubblewrap launcher template.');
  fs.writeFileSync(launcherFile, launcher.replace(originalReturn, launchPatch));
  const report = {
    bubblewrapCore: version,
    packageId: config.packageId,
    siteOrigin: config.siteOrigin,
    startPath: manifest.startUrl,
    versionName: config.appVersionName,
    versionCode: config.appVersionCode,
    minSdk,
    compileSdk,
    targetSdk,
    localBrandAssets: true,
    unsignedProject: true,
  };
  writeJson(path.join(output, 'twa-manifest.json'), manifest);
  writeJson(path.join(output, 'generation-report.json'), report);
  console.log(JSON.stringify({ output, ...report }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
