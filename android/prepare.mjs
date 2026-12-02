import fs from 'node:fs';
import path from 'node:path';
import { assetLinks, loadInputs, newOutput, option, twaManifest, writeJson } from './lib.mjs';

const args = process.argv.slice(2);
const command = args[0] ?? 'check';

try {
  const { config, web } = loadInputs(option(args, '--config'));
  const manifest = twaManifest(config, web);
  const missingCertificates = Object.entries(config.certificateRoles)
    .filter(([, fingerprints]) => fingerprints.length === 0)
    .map(([role]) => role);
  const report = {
    packageId: config.packageId,
    launchUrl: `${config.siteOrigin}${manifest.startUrl}`,
    manifestUrl: manifest.webManifestUrl,
    minSdk: config.minSdkVersion,
    targetSdk: config.targetSdkVersion,
    localInputsValid: true,
    missingCertificates,
    releaseReady: false,
    remainingChecks: ['signed bundle', 'live domain association', 'Play-installed device test', 'Play Console setup'],
  };

  if (command === 'check') {
    console.log(JSON.stringify(report, null, 2));
  } else if (command === 'generate') {
    const output = newOutput(option(args, '--out'));
    const statements = assetLinks(config);
    fs.mkdirSync(path.dirname(output), { recursive: true });
    fs.mkdirSync(output);
    writeJson(path.join(output, 'twa-manifest.json'), manifest);
    writeJson(path.join(output, 'readiness.json'), report);
    if (statements.length) writeJson(path.join(output, 'assetlinks.json'), statements);
    console.log(JSON.stringify({ output, ...report }, null, 2));
  } else {
    throw new Error('Usage: node android/prepare.mjs check [--config FILE] | generate --out NEW_DIRECTORY [--config FILE]');
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
