import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const root = fileURLToPath(new URL('../', import.meta.url));
const androidDir = fileURLToPath(new URL('.', import.meta.url));
export const publicDir = path.join(root, 'public');
const fingerprintPattern = /^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/;
const releaseFields = new Set([
  'packageId', 'siteOrigin', 'manifestPath', 'appVersionName', 'appVersionCode',
  'minSdkVersion', 'targetSdkVersion', 'certificateRoles', 'startPath',
]);
const certificateRoleNames = ['upload', 'playAppSigning'];

export function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

export function validateConfig(config) {
  if (!config || typeof config !== 'object' || Object.keys(config).some((key) => !releaseFields.has(key))) {
    throw new Error('The release config accepts only public metadata. Supply signing credentials at the terminal.');
  }
  if (config.packageId !== 'com.xprout.app' || config.siteOrigin !== 'https://xprout.app') {
    throw new Error('The Xprout wrapper requires com.xprout.app and https://xprout.app.');
  }
  if (config.manifestPath !== '/manifest.webmanifest' || config.startPath !== '/dashboard?source=twa') {
    throw new Error('Use the Xprout platform manifest and the merchant Play launch URL.');
  }
  if (config.minSdkVersion !== 24 || config.targetSdkVersion !== 36) {
    throw new Error('Use min SDK 24 and target SDK 36 for this Bubblewrap template.');
  }
  if (!Number.isInteger(config.appVersionCode) || config.appVersionCode < 1 || config.appVersionCode > 2100000000 ||
      typeof config.appVersionName !== 'string' || !/^\d+\.\d+\.\d+$/.test(config.appVersionName)) {
    throw new Error('A positive Android version code and a numeric major.minor.patch version are required.');
  }
  if (!config.certificateRoles || typeof config.certificateRoles !== 'object' ||
      Object.keys(config.certificateRoles).some((key) => !certificateRoleNames.includes(key))) {
    throw new Error('Certificate roles accept only the public upload and Play App Signing fingerprint arrays.');
  }
  const certificateRoles = {};
  for (const role of certificateRoleNames) {
    const values = config.certificateRoles[role];
    if (!Array.isArray(values)) throw new Error(`Missing SHA-256 certificate array for ${role}.`);
    certificateRoles[role] = [...new Set(values.map((value) => {
      const fingerprint = typeof value === 'string' ? value.trim().toUpperCase() : '';
      if (!fingerprintPattern.test(fingerprint)) throw new Error(`Invalid SHA-256 certificate for ${role}.`);
      return fingerprint;
    }))];
  }
  return { ...config, certificateRoles };
}

export function loadInputs(configFile = path.join(androidDir, 'release.config.json')) {
  return { config: validateConfig(readJson(configFile)), web: readJson(path.join(androidDir, 'web-manifest.json')) };
}

export function certificateFingerprints(config) {
  const { certificateRoles } = validateConfig(config);
  return [...new Set([...certificateRoles.upload, ...certificateRoles.playAppSigning])];
}

export function assetLinks(config) {
  const fingerprints = certificateFingerprints(config);
  if (!fingerprints.length) return [];
  return [{
    relation: ['delegate_permission/common.handle_all_urls'],
    target: { namespace: 'android_app', package_name: config.packageId, sha256_cert_fingerprints: fingerprints },
  }];
}

export function localManifestIcons(web) {
  if (web.id !== '/' || web.scope !== '/' || web.start_url !== '/') {
    throw new Error('Keep the Xprout PWA id and scope at / and the web start URL at /.');
  }
  const icons = {};
  for (const purpose of ['any', 'maskable']) {
    const icon = web.icons.find((item) => item.purpose === purpose && item.sizes === '512x512');
    if (!icon || !/^\/brand\/xprout\/v1\/[a-z0-9-]+\.png$/.test(icon.src) || icon.type !== 'image/png') {
      throw new Error(`The Android wrapper requires a local 512px ${purpose} PNG.`);
    }
    const png = fs.readFileSync(path.join(publicDir, icon.src.slice(1)));
    if (png.length < 24 || png.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
        png.toString('ascii', 12, 16) !== 'IHDR' || png.readUInt32BE(16) !== 512 || png.readUInt32BE(20) !== 512) {
      throw new Error(`Expected ${icon.src} to be a 512×512 PNG.`);
    }
    icons[purpose] = { ...icon, png };
  }
  return icons;
}

export function twaManifest(config, web, icons = localManifestIcons(web)) {
  const c = validateConfig(config);
  return {
    packageId: c.packageId,
    host: new URL(c.siteOrigin).host,
    name: web.name,
    launcherName: web.short_name,
    display: web.display,
    orientation: web.orientation,
    startUrl: c.startPath,
    fullScopeUrl: `${c.siteOrigin}${web.scope}`,
    webManifestUrl: `${c.siteOrigin}${c.manifestPath}`,
    iconUrl: `${c.siteOrigin}${icons.any.src}`,
    maskableIconUrl: `${c.siteOrigin}${icons.maskable.src}`,
    themeColor: web.theme_color,
    themeColorDark: web.theme_color,
    backgroundColor: web.background_color,
    navigationColor: web.background_color,
    navigationColorDark: web.background_color,
    navigationDividerColor: web.background_color,
    navigationDividerColorDark: web.background_color,
    appVersion: c.appVersionName,
    appVersionCode: c.appVersionCode,
    minSdkVersion: c.minSdkVersion,
    enableNotifications: false,
    enableSiteSettingsShortcut: true,
    splashScreenFadeOutDuration: 300,
    fallbackType: 'customtabs',
    additionalTrustedOrigins: [],
    signingKey: { path: '', alias: 'upload' },
    shortcuts: [],
    features: {},
    alphaDependencies: { enabled: false },
    generatorApp: 'bubblewrap-cli',
  };
}

export function option(args, name) {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith('--')) throw new Error(`Missing value for ${name}.`);
  return value;
}

export function newOutput(value) {
  if (!value) throw new Error('Supply --out with a new output directory.');
  const output = path.resolve(value);
  if (fs.existsSync(output)) throw new Error('Output already exists. Choose a new directory to preserve prior artifacts.');
  return output;
}
