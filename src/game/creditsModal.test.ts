import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FALLBACK_CREDITS_DOCUMENT,
  escapeHtml,
  isSafeExternalHttpUrl,
  normalizeCreditsDocument,
  renderCreditsEntriesHtml,
} from './creditsModal.ts';

const ROOT = process.cwd();

describe('Lobby Credits data, TASL schema & UI bindings', () => {
  it('ships valid matching src/data/credits.json and public/credits.json with required TASL fields', () => {
    const srcPath = path.join(ROOT, 'src', 'data', 'credits.json');
    const pubPath = path.join(ROOT, 'public', 'credits.json');
    assert.equal(fs.existsSync(srcPath), true, 'src/data/credits.json must exist');
    assert.equal(fs.existsSync(pubPath), true, 'public/credits.json must exist');

    const srcJson = JSON.parse(fs.readFileSync(srcPath, 'utf8'));
    const pubJson = JSON.parse(fs.readFileSync(pubPath, 'utf8'));
    assert.deepEqual(pubJson, srcJson, 'public/credits.json must match src/data/credits.json');

    assert.ok(Array.isArray(srcJson.entries) && srcJson.entries.length >= 2);
    for (const entry of srcJson.entries) {
      assert.ok(typeof entry.title === 'string' && entry.title.trim().length > 0);
      assert.ok(typeof entry.author === 'string' && entry.author.trim().length > 0);
      assert.ok(typeof entry.license === 'string' && entry.license.trim().length > 0);
      assert.equal(isSafeExternalHttpUrl(entry.sourceUrl), true, `Invalid sourceUrl for ${entry.title}`);
      assert.equal(isSafeExternalHttpUrl(entry.licenseUrl), true, `Invalid licenseUrl for ${entry.title}`);
      assert.ok(typeof entry.notes === 'string' && entry.notes.trim().length > 0);
      assert.ok(typeof entry.category === 'string' && entry.category.trim().length > 0);
    }
  });

  it('sanitizes unsafe URLs and escapes HTML injection in rendered credit cards', () => {
    assert.equal(isSafeExternalHttpUrl('https://poly.pizza/m/gYhoEOKItJ'), true);
    assert.equal(isSafeExternalHttpUrl('http://example.com/asset'), true);
    assert.equal(isSafeExternalHttpUrl('javascript:alert(1)'), false);
    assert.equal(isSafeExternalHttpUrl('data:text/html,<script>1</script>'), false);
    assert.equal(escapeHtml('<script>alert("x")</script>'), '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;');

    const doc = normalizeCreditsDocument({
      updatedAt: '2026-12-24',
      entries: [
        {
          title: '<b>Rocks Pack</b>',
          author: 'Quaternius',
          sourceUrl: 'javascript:alert(1)',
          license: 'CC0 1.0',
          licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
          notes: 'Normalized <merged> props',
          category: '3D Props',
        },
      ],
    });
    assert.equal(doc.entries[0].sourceUrl, '');
    const html = renderCreditsEntriesHtml(doc);
    assert.equal(html.includes('<b>Rocks Pack</b>'), false);
    assert.equal(html.includes('javascript:alert(1)'), false);
    assert.ok(html.includes('&lt;b&gt;Rocks Pack&lt;/b&gt;'));
    assert.ok(html.includes('target="_blank" rel="noopener noreferrer"'));
  });

  it('falls back safely when normalized document is invalid and renders fallback cards cleanly', () => {
    const doc = normalizeCreditsDocument(null);
    assert.equal(doc.entries.length, FALLBACK_CREDITS_DOCUMENT.entries.length);
    const html = renderCreditsEntriesHtml(doc);
    assert.ok(html.includes('Three.js WebGL Engine'));
    assert.ok(html.includes('credit-license-badge'));
  });

  it('keeps #btn-lobby-credits strictly inside #lobby-screen and wires modal open/close/Escape hooks in index.html', () => {
    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    const lobbyStart = html.indexOf('<div id="lobby-screen"');
    const lobbyEnd = html.indexOf('<!-- DAILY MISSIONS DRAWER MODAL');
    assert.ok(lobbyStart !== -1 && lobbyEnd > lobbyStart);
    const lobbySection = html.slice(lobbyStart, lobbyEnd);
    assert.ok(lobbySection.includes('id="btn-lobby-credits"'), 'Credits button must live inside #lobby-screen only');
    assert.ok(lobbySection.includes('data-ar-click="openCreditsModal"'));

    // Outside lobby-screen, there must not be duplicate in-match HUD credits buttons
    const afterLobby = html.slice(lobbyEnd);
    assert.equal(afterLobby.includes('id="btn-lobby-credits"'), false);
    assert.ok(afterLobby.includes('id="credits-modal"'));
    assert.ok(html.includes('closeCreditsModal()'));
    assert.ok(html.includes("const creditsModal = document.getElementById('credits-modal');"));
  });
});
