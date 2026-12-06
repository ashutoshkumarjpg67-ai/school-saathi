// Test entry point for `npm test`.
//
// The suite imports Supabase Edge-Function modules that are TypeScript
// (supabase/functions/_shared/*.ts). Node can only import .ts files since
// 22.6 (native type stripping); older Node throws ERR_UNKNOWN_FILE_EXTENSION.
// CI pins Node 20 (a workflow-file bump needs the GitHub `workflow` scope),
// so when the host is too old we re-run the same suite on Node 24 via npx.
// On a capable host (e.g. Node 26) this just spawns the local Node — no change
// in behaviour or results.
import { spawnSync } from 'node:child_process';

const [maj, min] = process.versions.node.split('.').map(Number);
const canStripTs = maj > 22 || (maj === 22 && min >= 6);
const isWin = process.platform === 'win32';

const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit', shell: isWin });

const r = canStripTs
  ? run(process.execPath, ['tests/run.mjs'])
  : run('npx', ['-y', 'node@24', 'tests/run.mjs']);

process.exit(r.status == null ? 1 : r.status);
