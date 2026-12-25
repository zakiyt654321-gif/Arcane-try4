import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  FULLSCREEN_SVG_ICONS,
  getFullscreenUiState,
  isFullscreenActive,
  isFullscreenSupported,
  toggleFullscreen,
  type FullscreenDocumentLike,
} from './fullscreen.ts';

const ROOT = process.cwd();

describe('Fullscreen controller', () => {
  it('detects support and active state across standard and webkit APIs', () => {
    assert.equal(isFullscreenSupported({}), false);
    assert.equal(isFullscreenSupported({ fullscreenEnabled: false, documentElement: { requestFullscreen: () => {} } }), false);

    const stdDoc: FullscreenDocumentLike = {
      fullscreenEnabled: true,
      fullscreenElement: null,
      documentElement: { requestFullscreen: () => {} },
      exitFullscreen: () => {},
    };
    assert.equal(isFullscreenSupported(stdDoc), true);
    assert.equal(isFullscreenActive(stdDoc), false);
    assert.equal(getFullscreenUiState(stdDoc).label, 'Enter Fullscreen');

    const activeDoc: FullscreenDocumentLike = {
      ...stdDoc,
      fullscreenElement: {} as Element,
    };
    assert.equal(isFullscreenActive(activeDoc), true);
    assert.equal(getFullscreenUiState(activeDoc).label, 'Exit Fullscreen');
    assert.equal(getFullscreenUiState(activeDoc).ariaPressed, 'true');

    const wkDoc: FullscreenDocumentLike = {
      webkitFullscreenEnabled: true,
      webkitFullscreenElement: {} as Element,
      documentElement: { webkitRequestFullscreen: () => {} },
      webkitExitFullscreen: () => {},
    };
    assert.equal(isFullscreenSupported(wkDoc), true);
    assert.equal(isFullscreenActive(wkDoc), true);
  });

  it('toggles enter/exit safely and degrades cleanly when unsupported or blocked', async () => {
    const calls: string[] = [];
    const doc: FullscreenDocumentLike = {
      fullscreenEnabled: true,
      fullscreenElement: null,
      documentElement: {
        requestFullscreen: () => {
          calls.push('enter');
          doc.fullscreenElement = {} as Element;
        },
      },
      exitFullscreen: () => {
        calls.push('exit');
        doc.fullscreenElement = null;
      },
    };
    const r1 = await toggleFullscreen(doc);
    assert.deepEqual(r1, { ok: true, active: true });
    const r2 = await toggleFullscreen(doc);
    assert.deepEqual(r2, { ok: true, active: false });
    assert.deepEqual(calls, ['enter', 'exit']);

    const blockedDoc: FullscreenDocumentLike = {
      fullscreenEnabled: true,
      fullscreenElement: null,
      documentElement: {
        requestFullscreen: () => Promise.reject(new Error('Permission denied')),
      },
    };
    const r3 = await toggleFullscreen(blockedDoc);
    assert.equal(r3.ok, false);
    assert.equal(r3.reason, 'Permission denied');

    const unsupported = await toggleFullscreen({});
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.reason, 'unsupported');
  });

  it('ships valid inline SVG icons and wires Fullscreen buttons in Lobby, Settings, and Pause menu', () => {
    for (const [key, svg] of Object.entries(FULLSCREEN_SVG_ICONS)) {
      assert.ok(svg.startsWith('<svg ') && svg.endsWith('</svg>'), `${key} icon must be inline SVG`);
      assert.ok(svg.includes('aria-hidden="true"'));
    }

    const html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
    assert.ok(html.includes('src="/src/game/fullscreen.ts"'));
    assert.ok(html.includes('id="btn-lobby-fullscreen"'));
    assert.ok(html.includes('id="btn-settings-fullscreen"'));
    assert.ok(html.includes('id="btn-pause-fullscreen"'));
    assert.ok(html.includes('toggleFullscreenMode'));
    assert.ok(html.includes('fullscreenchange'));
  });
});
