export interface CreditEntry {
  title: string;
  author: string;
  sourceUrl: string;
  license: string;
  licenseUrl: string;
  notes: string;
  category: string;
}

export interface CreditsDocument {
  updatedAt: string;
  entries: CreditEntry[];
}

export const FALLBACK_CREDITS_DOCUMENT: CreditsDocument = {
  updatedAt: '2026-12-25',
  entries: [
    {
      title: 'Arcane Royale Midnight Arcane 3D Arena Props',
      author: 'Arcane Royale Art & Tech Team',
      sourceUrl: 'https://github.com/zakiyt654321-gif/Arcane-try4',
      license: 'Original Game Assets',
      licenseUrl: 'https://github.com/zakiyt654321-gif/Arcane-try4',
      notes:
        'Original stylized low-poly uncompressed glTF 2.0 (.glb) assets authored for all 9 active arena prop slots: pillar, wall (masonry/ruin alias), obelisk, chest (crate alias), barrel, boulder (rock alias), tree, dead_tree, and bush. Grounded at y=0, <= 200 KB each, and <= 3,600 non-indexed vertices per single-material BatchedMesh/InstancedMesh batch.',
      category: 'Original · 3D Arena Props',
    },
    {
      title: 'Arcane Royale Sanctuary Architecture & Animated Jump Pads',
      author: 'Arcane Royale 3D Engine (Three.js)',
      sourceUrl: 'https://threejs.org/',
      license: 'Original Game Assets / MIT',
      licenseUrl: 'https://opensource.org/licenses/MIT',
      notes:
        'Procedural beveled stone Sanctuary dais, 4 merged rune braziers sharing the global 3-light dynamic pool, and animated emissive jump_pad rune discs.',
      category: 'Engine · Procedural 3D Landmarks',
    },
    {
      title: 'Arcane Royale Champion Sprites & Biome Moonlit Textures',
      author: 'Arcane Royale Art Pack',
      sourceUrl: 'https://github.com/zakiyt654321-gif/Arcane-try4',
      license: 'Original Game Assets',
      licenseUrl: 'https://github.com/zakiyt654321-gif/Arcane-try4',
      notes:
        'Custom painted Moonlit Arcane Citadel, Whispering Grove, Obsidian Forge, and Tidal Ruins terrain tiles plus The Berserker, Tidecaller, and Shadow character sheets.',
      category: '2D Art & Biome Surfaces',
    },
    {
      title: 'Three.js WebGL Engine',
      author: 'mrdoob & Three.js Contributors',
      sourceUrl: 'https://threejs.org/',
      license: 'MIT',
      licenseUrl: 'https://opensource.org/licenses/MIT',
      notes: 'Unified single-draw-call BatchedMesh / InstancedMesh renderer, GLTFLoader, and RoomEnvironment IBL.',
      category: 'Rendering Engine',
    },
  ],
};

export function isSafeExternalHttpUrl(rawUrl: unknown): boolean {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function escapeHtml(value: unknown): string {
  const str = typeof value === 'string' ? value : String(value ?? '');
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function normalizeCreditsDocument(raw: unknown): CreditsDocument {
  if (!raw || typeof raw !== 'object') {
    return {
      updatedAt: FALLBACK_CREDITS_DOCUMENT.updatedAt,
      entries: [...FALLBACK_CREDITS_DOCUMENT.entries],
    };
  }
  const obj = raw as Record<string, unknown>;
  const updatedAt =
    typeof obj.updatedAt === 'string' && obj.updatedAt.trim().length > 0
      ? obj.updatedAt.trim()
      : FALLBACK_CREDITS_DOCUMENT.updatedAt;

  const rawEntries = Array.isArray(obj.entries) ? obj.entries : [];
  const entries: CreditEntry[] = [];
  for (const item of rawEntries) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
    const author = typeof rec.author === 'string' ? rec.author.trim() : '';
    const license = typeof rec.license === 'string' ? rec.license.trim() : '';
    if (!title || !author || !license) continue;
    entries.push({
      title,
      author,
      sourceUrl: isSafeExternalHttpUrl(rec.sourceUrl) ? String(rec.sourceUrl).trim() : '',
      license,
      licenseUrl: isSafeExternalHttpUrl(rec.licenseUrl) ? String(rec.licenseUrl).trim() : '',
      notes: typeof rec.notes === 'string' ? rec.notes.trim() : '',
      category: typeof rec.category === 'string' && rec.category.trim() ? rec.category.trim() : 'Asset Attribution',
    });
  }

  return {
    updatedAt,
    entries: entries.length > 0 ? entries : [...FALLBACK_CREDITS_DOCUMENT.entries],
  };
}

export function renderCreditsEntriesHtml(doc: CreditsDocument): string {
  return doc.entries
    .map((entry) => {
      const safeTitle = escapeHtml(entry.title);
      const safeAuthor = escapeHtml(entry.author);
      const safeLicense = escapeHtml(entry.license);
      const safeCategory = escapeHtml(entry.category);
      const safeNotes = escapeHtml(entry.notes);

      const licenseTag = isSafeExternalHttpUrl(entry.licenseUrl)
        ? `<a class="credit-license-badge" href="${escapeHtml(entry.licenseUrl)}" target="_blank" rel="noopener noreferrer">${safeLicense}</a>`
        : `<span class="credit-license-badge">${safeLicense}</span>`;

      const sourceLink = isSafeExternalHttpUrl(entry.sourceUrl)
        ? `<a class="credit-source-link" href="${escapeHtml(entry.sourceUrl)}" target="_blank" rel="noopener noreferrer">Source ↗</a>`
        : '';

      return `<article class="credit-entry-card">
  <div class="credit-entry-top">
    <span class="credit-category-label">${safeCategory}</span>
    ${licenseTag}
  </div>
  <h3 class="credit-entry-title">${safeTitle}</h3>
  <div class="credit-entry-meta">
    <span>By <strong>${safeAuthor}</strong></span>
    ${sourceLink}
  </div>
  ${safeNotes ? `<p class="credit-entry-notes">${safeNotes}</p>` : ''}
</article>`;
    })
    .join('\n');
}

let cachedCreditsDoc: CreditsDocument | null = null;
let creditsBindingsInitialized = false;

export async function loadCreditsDocument(): Promise<CreditsDocument> {
  if (cachedCreditsDoc) return cachedCreditsDoc;
  if (typeof fetch !== 'function') {
    cachedCreditsDoc = normalizeCreditsDocument(FALLBACK_CREDITS_DOCUMENT);
    return cachedCreditsDoc;
  }
  try {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 3000) : null;
    try {
      const res = await fetch('./credits.json', {
        cache: 'no-cache',
        signal: controller ? controller.signal : undefined,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      cachedCreditsDoc = normalizeCreditsDocument(json);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {
    cachedCreditsDoc = normalizeCreditsDocument(FALLBACK_CREDITS_DOCUMENT);
  }
  return cachedCreditsDoc;
}

export function initCreditsModalBindings(): void {
  if (creditsBindingsInitialized || typeof document === 'undefined') return;
  creditsBindingsInitialized = true;

  const modal = document.getElementById('credits-modal');
  if (modal) {
    modal.addEventListener('click', (event) => {
      if (event.target === modal) {
        closeCreditsModal();
      }
    });
  }
}

export async function openCreditsModal(): Promise<void> {
  if (typeof document === 'undefined') return;
  initCreditsModalBindings();
  const modal = document.getElementById('credits-modal');
  const listEl = document.getElementById('credits-modal-list');
  const updatedEl = document.getElementById('credits-modal-updated');
  if (!modal || !listEl) return;

  // Render immediate safe fallback while refreshing live credits.json if needed
  const initialDoc = cachedCreditsDoc ?? normalizeCreditsDocument(FALLBACK_CREDITS_DOCUMENT);
  listEl.innerHTML = renderCreditsEntriesHtml(initialDoc);
  if (updatedEl) updatedEl.textContent = `Updated ${initialDoc.updatedAt}`;
  modal.classList.remove('hidden');

  const doc = await loadCreditsDocument();
  if (!modal.classList.contains('hidden')) {
    listEl.innerHTML = renderCreditsEntriesHtml(doc);
    if (updatedEl) updatedEl.textContent = `Updated ${doc.updatedAt}`;
  }
}

export function closeCreditsModal(): void {
  if (typeof document === 'undefined') return;
  const modal = document.getElementById('credits-modal');
  if (modal) modal.classList.add('hidden');
}

declare global {
  interface Window {
    ArcaneCreditsUI?: {
      openCreditsModal: () => Promise<void>;
      closeCreditsModal: () => void;
      loadCreditsDocument: () => Promise<CreditsDocument>;
    };
  }
}

if (typeof window !== 'undefined') {
  window.ArcaneCreditsUI = {
    openCreditsModal,
    closeCreditsModal,
    loadCreditsDocument,
  };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', () => initCreditsModalBindings(), { once: true });
    } else {
      initCreditsModalBindings();
    }
  }
}
