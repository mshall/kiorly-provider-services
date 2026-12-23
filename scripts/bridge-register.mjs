#!/usr/bin/env node
// V20.1 section 06: every bridge to the marketplace has an owner, reason, removal condition, expiry, monitoring, cleanup task and tests.
// `node scripts/bridge-register.mjs` checks docs/BRIDGE_REGISTER.json against the code (drift guard); `--write` regenerates docs/BRIDGE_REGISTER.md.
import { readFileSync, writeFileSync } from 'node:fs';
const reg = JSON.parse(readFileSync('docs/BRIDGE_REGISTER.json', 'utf8'));
const handles = readFileSync('apps/api/src/marketplace-bridge/marketplace-handles.ts', 'utf8');
const mod = readFileSync('apps/api/src/marketplace-bridge/marketplace-bridge.module.ts', 'utf8');
const ids = new Set(reg.bridges.map((b) => b.id));
const bad = [];
const need = ['reason', 'removal', 'expiry', 'cleanup', 'methods', 'token'];
for (const b of reg.bridges) for (const k of need) if (!b[k] || !String(b[k]).trim()) bad.push(`${b.id}: missing ${k}`);
for (const k of ['owner', 'monitoring', 'tests']) if (!reg.defaults[k]) bad.push(`defaults: missing ${k}`);
const body = handles.slice(handles.indexOf('BRIDGED_HANDLES'));
for (const m of body.matchAll(/^\s{2}([A-Za-z]+): \{ token: SVC\./gm)) if (!ids.has(`handle.${m[1]}`)) bad.push(`code bridge handle ${m[1]} is not in the register`);
for (const id of ids) if (id.startsWith('handle.') && !new RegExp(`^\\s{2}${id.slice(7)}: \\{ token: SVC\\.`, 'm').test(body)) bad.push(`register row ${id} has no bridge in the code (remove the row once the bridge is gone)`);
for (const m of mod.matchAll(/provide: ([A-Z_][A-Za-z_.]*)[,\s]/g)) {
  const t = m[1]; if (['MARKETPLACE_OWNED_READS', 'MARKETPLACE_OWNED_ACCESS', 'h.token'].includes(t)) continue;
  if (!ids.has(`token.${t}`)) bad.push(`code bridge token ${t} is not in the register`);
}
for (const id of ids) if (id.startsWith('token.') && !mod.includes(id.slice(6))) bad.push(`register row ${id} has no bridge in the code`);
if (process.argv.includes('--write')) {
  const rows = reg.bridges.map((b) => `| \`${b.id}\` | ${b.methods} | ${b.reason} | ${b.removal} | ${b.expiry} | ${b.cleanup} |`).join('\n');
  writeFileSync('docs/BRIDGE_REGISTER.md', `# Bridge register (V20.1 section 06)\n\nGenerated from \`docs/BRIDGE_REGISTER.json\` by \`node scripts/bridge-register.mjs --write\`. ${reg.note}\n\nEvidence: ${reg.evidenceLabel}.\n\n- Owner (all rows): ${reg.defaults.owner}\n- Recorded: ${reg.recorded}\n- Monitoring (all rows): ${reg.defaults.monitoring}\n- Tests (all rows): ${reg.defaults.tests}\n\n| Bridge | Behaviour while the owner port is not remote | Reason | Removal condition | Expiry | Cleanup task |\n|---|---|---|---|---|---|\n${rows}\n\nDrift guard: \`node scripts/bridge-register.mjs\` fails when a bridge in \`marketplace-handles.ts\` or \`marketplace-bridge.module.ts\` is missing here, or a row has no bridge in the code.\n`);
}
if (bad.length) { console.error(bad.join('\n')); console.error('bridge-register: FAIL'); process.exit(1); }
console.log(`bridge-register: OK (${reg.bridges.length} bridges)`);
