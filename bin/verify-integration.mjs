#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';

function parseArgs(argv) {
  const opts = { root: process.cwd(), src: 'src', envVars: [], optionalTables: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root' && argv[i + 1]) opts.root = path.resolve(argv[++i]);
    else if (arg === '--src' && argv[i + 1]) opts.src = argv[++i];
    else if (arg === '--env-var' && argv[i + 1]) opts.envVars.push(argv[++i]);
    else if (arg === '--optional-table' && argv[i + 1]) opts.optionalTables.push(argv[++i]);
  }
  return opts;
}

function collectSourceFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      out.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx|js|jsx|mts|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const opts = parseArgs(process.argv.slice(2));
const errors = [];
const warnings = [];

const pkgPath = path.join(opts.root, 'package.json');
if (!fs.existsSync(pkgPath)) {
  errors.push(`Missing package.json at ${pkgPath}`);
} else {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  const dep = pkg.dependencies?.['@mithunkumarjain/client-sync'] ?? pkg.devDependencies?.['@mithunkumarjain/client-sync'];
  if (!dep) {
    errors.push('package.json does not declare @mithunkumarjain/client-sync');
  } else if (String(dep).startsWith('file:')) {
    errors.push(`@mithunkumarjain/client-sync must use a published semver range, found "${dep}"`);
  } else {
    const installedPkgPath = path.join(opts.root, 'node_modules', '@mithunkumarjain', 'client-sync', 'package.json');
    if (!fs.existsSync(installedPkgPath)) {
      errors.push('node_modules/@mithunkumarjain/client-sync is not installed (run npm install)');
    } else {
      const installedVer = JSON.parse(fs.readFileSync(installedPkgPath, 'utf8')).version;
      const wanted = String(dep).replace(/^[~^>=<\s]+/, '');
      if (installedVer && wanted && installedVer.localeCompare(wanted, undefined, { numeric: true }) < 0) {
        errors.push(`Installed @mithunkumarjain/client-sync@${installedVer} is older than package.json "${dep}" (run npm install)`);
      }
      const viteMetaPath = path.join(opts.root, 'node_modules', '.vite', 'deps', '_metadata.json');
      if (fs.existsSync(viteMetaPath)) {
        const installedMtime = fs.statSync(installedPkgPath).mtimeMs;
        const viteMtime = fs.statSync(viteMetaPath).mtimeMs;
        if (viteMtime < installedMtime) {
          warnings.push('Vite .vite/deps cache is older than installed client-sync; restart npm run dev');
        }
      }
    }
  }
}

const srcDir = path.resolve(opts.root, opts.src);
const files = collectSourceFiles(srcDir);
const combined = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');

const providerMatch = combined.match(/<ClientSyncProvider[\s\S]*?>/);
if (!providerMatch) {
  errors.push(`ClientSyncProvider is not mounted in ${opts.src}/`);
} else {
  const providerTag = providerMatch[0];
  for (const prop of ['engine=', 'tables=', 'store=', 'googleClientId=', 'storagePrefix=']) {
    if (!providerTag.includes(prop)) {
      errors.push(`ClientSyncProvider is missing required prop: ${prop.replace('=', '')}`);
    }
  }
  if (opts.optionalTables.length > 0 && !providerTag.includes('isTableEnabled=')) {
    errors.push('ClientSyncProvider must pass isTableEnabled when optional tables are configured');
  }
}

for (const component of [
  'SyncStatusPill',
  'SyncPermissionBanner',
  'ConflictResolutionModal',
  'SyncAndBackupsPanel',
]) {
  if (!new RegExp(`<${component}[\\s/>]`).test(combined)) {
    errors.push(`Required UI component <${component} /> is not rendered in ${opts.src}/`);
  }
}

if (!/createClientSyncEngine\s*\([\s\S]*?storagePrefix\s*:/.test(combined)) {
  errors.push(`createClientSyncEngine must configure storagePrefix in ${opts.src}/`);
}

const checksLocal = /context\?\.\s*channel\s*===\s*['"]local['"]/.test(combined);
const checksDrive = /context\?\.\s*channel\s*===\s*['"]drive['"]/.test(combined);
if (checksLocal !== checksDrive) {
  errors.push('isTableEnabled channel parity mismatch: must handle both "local" and "drive" channels');
}

for (const table of opts.optionalTables) {
  const optionalPattern = new RegExp(`name\\s*:\\s*['"]${table}['"][\\s\\S]{0,120}syncPolicy\\s*:\\s*['"]optional['"]`);
  if (!optionalPattern.test(combined)) {
    errors.push(`Optional table "${table}" must declare syncPolicy: "optional"`);
  }
}

for (const envVar of opts.envVars) {
  if (!combined.includes(envVar)) {
    errors.push(`Env var "${envVar}" is not referenced in ${opts.src}/`);
  }
  const envLocalPath = path.join(opts.root, '.env.local');
  if (fs.existsSync(envLocalPath)) {
    const envText = fs.readFileSync(envLocalPath, 'utf8');
    const m = envText.match(new RegExp(`^${envVar}=(.*)$`, 'm'));
    if (!m || !m[1].trim()) {
      warnings.push(`${envVar} is empty in .env.local (Drive OAuth will show missing-config error)`);
    }
  }
}

for (const w of warnings) {
  console.warn(`WARN [client-sync-verify] ${w}`);
}

if (errors.length > 0) {
  for (const e of errors) {
    console.error(`ERROR [client-sync-verify] ${e}`);
  }
  process.exit(1);
}

console.log(`PASS [client-sync-verify] Checked ${files.length} source files (0 errors, ${warnings.length} warnings)`);
