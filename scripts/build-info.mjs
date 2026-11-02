// Writes build metadata next to the compiled main process. The Sentry DSN comes from the build environment
// (KESTREL_SENTRY_DSN, e.g. a CI secret) so it is never committed; without it crash reporting is unavailable.
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs';
import { execSync } from 'node:child_process';

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
let commit = '';
try { commit = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch {}
mkdirSync('dist/node', { recursive: true });
writeFileSync('dist/node/build-info.json', JSON.stringify({
  version: pkg.version, commit, builtAt: new Date().toISOString(), sentryDsn: process.env.KESTREL_SENTRY_DSN || '',
}, null, 2));
console.log(`build-info: v${pkg.version} ${commit}${process.env.KESTREL_SENTRY_DSN ? ' (crash reporting available)' : ''}`);
