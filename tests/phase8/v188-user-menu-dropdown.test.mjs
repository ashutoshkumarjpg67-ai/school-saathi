import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createAppContext } from '../harness.mjs';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

test('v188: topbar houses Language, Theme, and Logout inside Profile Avatar Dropdown Menu', () => {
  const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.match(html, /id="userMenuWrap"/);
  assert.match(html, /id="userMenuBtn"[^>]*onclick="toggleUserMenu\(event\)"/);
  assert.match(html, /id="userMenuDrop"[^>]*role="menu"/);
  const dropMatch = html.match(/id="userMenuDrop"[\s\S]*?<\/header>/);
  assert.ok(dropMatch, 'userMenuDrop must live inside header');
  assert.match(dropMatch[0], /id="langBtn"/);
  assert.match(dropMatch[0], /id="themeBtn"/);
  assert.match(dropMatch[0], /closeUserMenu\(\);logout\(\)/);

  const css = fs.readFileSync(path.join(ROOT, 'styles.css'), 'utf8');
  assert.match(css, /\.user-menu-wrap\{/);
  assert.match(css, /\.user-menu-drop\{/);
  assert.match(css, /\.user-menu-logout\{/);
});

test('v188: toggleUserMenu and closeUserMenu toggle visibility and aria-expanded', () => {
  const ctx = createAppContext();
  const res = ctx.run(`(() => {
    var hidden = true;
    var expanded = 'false';
    var orig = $;
    $ = function (id) {
      if (id === 'userMenuDrop') return {
        classList: {
          contains: function (c) { return c === 'hidden' ? hidden : false; },
          toggle: function (c, force) { if (c === 'hidden') hidden = !!force; },
          add: function (c) { if (c === 'hidden') hidden = true; }
        }
      };
      if (id === 'userMenuBtn') return {
        setAttribute: function (k, v) { if (k === 'aria-expanded') expanded = v; }
      };
      return orig(id);
    };
    var opened = toggleUserMenu();
    var afterOpen = { opened: opened, hidden: hidden, expanded: expanded };
    closeUserMenu();
    var afterClose = { hidden: hidden, expanded: expanded };
    return { afterOpen: afterOpen, afterClose: afterClose };
  })()`);
  assert.equal(res.afterOpen.opened, true);
  assert.equal(res.afterOpen.hidden, false);
  assert.equal(res.afterOpen.expanded, 'true');
  assert.equal(res.afterClose.hidden, true);
  assert.equal(res.afterClose.expanded, 'false');
});
