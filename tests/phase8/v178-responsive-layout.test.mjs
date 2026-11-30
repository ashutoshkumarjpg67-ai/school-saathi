import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v178: styles.css enforces zero horizontal overflow and compact mobile topbar/dashboard proportions', () => {
  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.match(css, /html,body,\.app,\.main\{overflow-x:hidden;max-width:100%\}/);
  assert.match(css, /\.stat,\.card,\.action-card,\.grid2>\*,\.grid2e>\*,\.tbl-wrap/);
  assert.match(css, /\.stats\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.action-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.topbar \.who\{display:none\}/);
  assert.match(css, /\.tabs,\.pill-tabs\{flex-wrap:nowrap;overflow-x:auto/);
});
