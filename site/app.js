(() => {
  'use strict';

  const REPO = 'thrtn70/goop';
  const RELEASES_API = `https://api.github.com/repos/${REPO}/releases?per_page=12`;
  const ARCHIVE_LIMIT = 3;
  // v0.3.12 is the first build that ships its bundled tools' licence texts
  // and sources, with FFmpeg 7.1.6, on top of v0.3.11's React Router 7.18.7,
  // v0.3.10's lcms2 6.3.0 and Little CMS 2.20 and v0.3.9's SQLite 3.54.1
  // (RUSTSEC-2026-0459). Nothing older is ever promoted as the current
  // download, even if GitHub still reports it as the latest release.
  const MIN_MAC_VERSION = [0, 3, 12];
  const MAC_DMG = /^Goop_(\d+\.\d+\.\d+)_aarch64\.dmg$/;
  const RELEASE_DOWNLOADS = `https://github.com/${REPO}/releases/download/`;

  function isHTTPS(url) {
    try {
      return new URL(url).protocol === 'https:';
    } catch {
      return false;
    }
  }

  /* ----------------------------------------------------------------
   * Archive — list of recent releases
   * ---------------------------------------------------------------- */

  function formatReleaseDate(iso) {
    if (typeof iso !== 'string') return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    });
  }

  function looksUnstable(release) {
    const tag = (release?.tag_name || '').toLowerCase();
    const name = (release?.name || '').toLowerCase();
    if (release?.prerelease === true || release?.draft === true) return true;
    // Anchored on purpose. Scanning the whole title for these words brands
    // ordinary releases: "Pause video downloads" contains "use v" (pa-USE
    // Video), "Reuse verified…" does too, and "Fix broken thumbnails" contains
    // "broken". A warning worth a public flag leads the title, or says
    // "do not use" / "use v<number>" outright.
    if (/^\s*\W*(broken|unstable)\b/.test(name)) return true;
    if (/\bdo not use\b|\buse\s+v\d/.test(name)) return true;
    if (/-rc|-beta|-alpha|-pre/.test(tag)) return true;
    return false;
  }

  function renderArchive(releases) {
    const list = document.querySelector('[data-archive-list]');
    if (!list || !Array.isArray(releases) || releases.length === 0) return;

    const items = releases.slice(0, ARCHIVE_LIMIT).map((r, i) => renderArchiveItem(r, i));
    list.replaceChildren(...items);
  }

  function renderArchiveItem(release, index) {
    const li = document.createElement('li');
    li.className = 'archive__row';

    const numeral = document.createElement('span');
    numeral.className = 'archive__numeral';
    numeral.setAttribute('aria-hidden', 'true');
    numeral.textContent = String(index + 1).padStart(2, '0');

    const meta = document.createElement('div');
    meta.className = 'archive__meta';

    const tag = document.createElement('span');
    tag.className = 'archive__tag';
    tag.textContent = release.tag_name || '';

    const date = document.createElement('time');
    date.className = 'archive__date';
    date.dateTime = release.published_at || '';
    date.textContent = formatReleaseDate(release.published_at);

    meta.appendChild(tag);
    if (date.textContent) meta.appendChild(date);

    if (looksUnstable(release)) {
      const flag = document.createElement('span');
      flag.className = 'archive__flag';
      flag.textContent = release.prerelease ? 'pre-release' : 'flagged';
      meta.appendChild(flag);
    }

    const title = document.createElement('p');
    title.className = 'archive__title';
    title.textContent = release.name && release.name !== release.tag_name
      ? release.name
      : 'Goop release';

    const links = document.createElement('div');
    links.className = 'archive__links';

    const notesURL = typeof release.html_url === 'string' && isHTTPS(release.html_url)
      ? release.html_url
      : null;

    if (notesURL) {
      const link = makeLink(notesURL, 'Release page');
      link.setAttribute('aria-label', `Release page for ${release.tag_name || 'Goop'}`);
      links.appendChild(link);
    }

    const body = document.createElement('div');
    body.className = 'archive__body';
    body.appendChild(title);
    if (links.children.length > 0) body.appendChild(links);

    li.appendChild(numeral);
    li.appendChild(meta);
    li.appendChild(body);
    return li;
  }

  function makeLink(href, label) {
    const a = document.createElement('a');
    a.href = href;
    a.className = 'archive__link';
    a.rel = 'noopener';
    a.textContent = label;
    return a;
  }

  function archiveFallback() {
    const list = document.querySelector('[data-archive-list]');
    if (!list) return;
    const li = document.createElement('li');
    li.className = 'archive__fallback-row';
    const text = document.createElement('p');
    text.className = 'archive__fallback';
    const a = document.createElement('a');
    a.href = `https://github.com/${REPO}/releases`;
    a.rel = 'noopener';
    a.textContent = 'all releases on GitHub';
    text.appendChild(document.createTextNode('Could not load the archive right now. See '));
    text.appendChild(a);
    text.appendChild(document.createTextNode('.'));
    li.appendChild(text);
    list.replaceChildren(li);
  }

  async function fetchReleases() {
    try {
      const res = await fetch(RELEASES_API, {
        headers: { Accept: 'application/vnd.github+json' },
      });
      if (!res.ok) return null;
      const data = await res.json();
      if (!Array.isArray(data)) return null;
      return data;
    } catch {
      return null;
    }
  }

  function initArchive(releases) {
    const list = document.querySelector('[data-archive-list]');
    if (!list) return true;
    // An empty array is truthy, so this has to test length too — otherwise a
    // 200 with no releases falls through to renderArchive(), which returns
    // without touching the DOM and leaves the skeleton rows up forever. The
    // ghost bars carry no shimmer by design, so that reads as broken, not busy.
    if (!releases || releases.length === 0) {
      archiveFallback();
      return false;
    }
    renderArchive(releases);
    return true;
  }

  /* ----------------------------------------------------------------
   * Current macOS download
   *
   * The static markup links the v0.3.12 release page. When the release list
   * loads, the download points straight at the newest stable DMG at or above
   * MIN_MAC_VERSION, served from this repository's own release downloads.
   * ---------------------------------------------------------------- */

  function parseVersion(tag) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(typeof tag === 'string' ? tag : '');
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }

  function compareVersions(a, b) {
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
  }

  function macInstaller(release) {
    if (looksUnstable(release)) return null;
    const version = parseVersion(release?.tag_name);
    if (!version || compareVersions(version, MIN_MAC_VERSION) < 0) return null;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    for (const asset of assets) {
      const name = typeof asset?.name === 'string' ? asset.name : '';
      const match = MAC_DMG.exec(name);
      if (!match || match[1] !== version.join('.')) continue;
      // Exactly this release's own download URL, nothing else.
      if (asset.browser_download_url !== `${RELEASE_DOWNLOADS}${release.tag_name}/${name}`) continue;
      return { tag: release.tag_name, version, url: asset.browser_download_url };
    }
    return null;
  }

  function applyMacInstaller(releases) {
    let best = null;
    for (const release of releases) {
      const installer = macInstaller(release);
      if (installer && (!best || compareVersions(installer.version, best.version) > 0)) best = installer;
    }
    if (!best) return;
    document.querySelectorAll('[data-mac-url]').forEach((link) => {
      link.href = best.url;
    });
    document.querySelectorAll('[data-latest-version]').forEach((label) => {
      label.textContent = `v${best.version.join('.')}`;
    });
    // best.tag already matched parseVersion, so it is safe in a path.
    document.querySelectorAll('[data-latest-url]').forEach((link) => {
      link.href = `https://github.com/${REPO}/releases/tag/${best.tag}`;
    });
  }

  /* ----------------------------------------------------------------
   * Cursor-driven typographic response (overdrive)
   *
   * Each character in the hero headline shifts variable-font weight
   * based on its distance from the cursor. A faint paragraph-mark
   * trails the cursor through the page. Both effects are gated on
   * pointer:fine devices with prefers-reduced-motion: no-preference.
   * ---------------------------------------------------------------- */

  const HERO_WEIGHT_MIN = 380;
  const HERO_WEIGHT_MAX = 800;
  const HERO_REST = 600;
  const HERO_RADIUS = 360;
  const WEIGHT_LERP = 0.18;
  const IDLE_MS = 900;
  const REST_FADE_MS = 1600;

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function splitHeadlineChars(headline) {
    if (!headline || headline.dataset.charsSplit === '1') return [];

    const fullText = headline.textContent.replace(/\s+/g, ' ').trim();
    headline.setAttribute('aria-label', fullText);

    const chars = [];
    const lines = headline.querySelectorAll('.hero__headline-line');
    lines.forEach((line) => {
      const text = line.textContent;
      line.textContent = '';
      line.setAttribute('aria-hidden', 'true');
      for (const ch of text) {
        if (ch === ' ' || ch === ' ') {
          line.appendChild(document.createTextNode(ch));
          continue;
        }
        const span = document.createElement('span');
        span.className = 'hero__char';
        span.textContent = ch;
        line.appendChild(span);
        chars.push(span);
      }
    });
    headline.dataset.charsSplit = '1';
    return chars;
  }

  function initCursorChoreography() {
    const supportsHover = window.matchMedia?.('(hover: hover) and (pointer: fine)').matches;
    if (!supportsHover) return;
    const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return;

    const headline = document.querySelector('.hero__headline');
    if (!headline) return;

    const chars = splitHeadlineChars(headline);
    if (chars.length === 0) return;

    const state = {
      mouseX: window.innerWidth / 2,
      mouseY: -1000,
      lastMove: 0,
      heroVisible: true,
      ticking: false,
      charWeights: new WeakMap(),
    };

    chars.forEach((c) => {
      state.charWeights.set(c, HERO_REST);
      c.style.fontVariationSettings = `"wght" ${HERO_REST}`;
    });

    const heroSection = document.querySelector('.hero');
    if (heroSection && 'IntersectionObserver' in window) {
      const io = new IntersectionObserver(
        ([entry]) => {
          state.heroVisible = entry.isIntersecting;
          // Settle the weights on the way out. The loop's keep-alive test
          // below reads charWeights whether or not the hero is visible, so
          // characters left mid-surge kept it rescheduling at 60fps for the
          // rest of the visit — offscreen, nothing was ever going to move
          // them back toward rest. Wiggle the headline, scroll down, and the
          // loop ran forever doing nothing. Snapping to rest here also means
          // scrolling back up finds the headline at its resting weight.
          if (!entry.isIntersecting) {
            for (const c of chars) {
              state.charWeights.set(c, HERO_REST);
              c.style.fontVariationSettings = `"wght" ${HERO_REST}`;
            }
          }
        },
        { threshold: 0 },
      );
      io.observe(heroSection);
    }

    function loop(now) {
      // Hero char weights — read all rects first, then write all weights.
      // Batching avoids per-char layout thrash from interleaved reads/writes.
      // While the cursor is active (recently moved) chars near the cursor
      // surge toward MAX; far chars drop toward MIN. After the cursor goes
      // idle, every char returns to a comfortable REST weight.
      if (state.heroVisible) {
        const idleFor = now - state.lastMove;
        const isIdle = idleFor > IDLE_MS;
        const targets = new Array(chars.length);

        if (isIdle) {
          for (let i = 0; i < chars.length; i++) targets[i] = HERO_REST;
        } else {
          for (let i = 0; i < chars.length; i++) {
            const rect = chars[i].getBoundingClientRect();
            if (rect.width === 0) {
              targets[i] = null;
              continue;
            }
            const cx = rect.left + rect.width / 2;
            const cy = rect.top + rect.height / 2;
            const dist = Math.hypot(state.mouseX - cx, state.mouseY - cy);
            if (dist >= HERO_RADIUS) {
              targets[i] = HERO_WEIGHT_MIN;
            } else {
              const t = 1 - dist / HERO_RADIUS;
              targets[i] = HERO_WEIGHT_MIN + (HERO_WEIGHT_MAX - HERO_WEIGHT_MIN) * (t * t);
            }
          }
        }

        for (let i = 0; i < chars.length; i++) {
          if (targets[i] === null) continue;
          const c = chars[i];
          const current = state.charWeights.get(c) ?? HERO_REST;
          const next = lerp(current, targets[i], WEIGHT_LERP);
          state.charWeights.set(c, next);
          c.style.fontVariationSettings = `"wght" ${Math.round(next)}`;
        }
      }

      const idleSince = now - state.lastMove;

      // Keep the loop alive while there is recent activity OR while chars
      // are still lerping back to their resting weight.
      const stillSettling = chars.some((c) => {
        const w = state.charWeights.get(c) ?? HERO_REST;
        return Math.abs(w - HERO_REST) > 0.6;
      });

      if (idleSince < IDLE_MS + REST_FADE_MS || stillSettling) {
        requestAnimationFrame(loop);
      } else {
        state.ticking = false;
      }
    }

    function onMove(e) {
      state.mouseX = e.clientX;
      state.mouseY = e.clientY;
      state.lastMove = performance.now();
      if (!state.ticking) {
        state.ticking = true;
        requestAnimationFrame(loop);
      }
    }

    document.addEventListener('mousemove', onMove, { passive: true });
  }

  /* ----------------------------------------------------------------
   * Boot
   * ---------------------------------------------------------------- */

  function setFetchStatus(failed) {
    const status = document.querySelector('[data-fetch-status]');
    if (status) status.hidden = !failed;
  }

  function initWorkflowExamples() {
    const choices = document.querySelector('[data-workflow-choices]');
    const panels = document.querySelectorAll('[data-workflow-panel]');
    if (!choices || !panels.length) return;

    choices.addEventListener('change', (event) => {
      const input = event.target;
      if (!(input instanceof HTMLInputElement) || !input.matches('[data-workflow-choice]') || !input.checked) return;
      panels.forEach((panel) => {
        panel.hidden = panel.dataset.workflowPanel !== input.value;
      });
    });
    choices.hidden = false;
  }

  async function init() {
    initCursorChoreography();
    initWorkflowExamples();
    const releases = await fetchReleases();
    // The download link first: an archive rendering problem must not keep
    // visitors on the fallback link.
    if (releases) applyMacInstaller(releases);
    const archiveLoaded = initArchive(releases);
    setFetchStatus(!archiveLoaded);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
