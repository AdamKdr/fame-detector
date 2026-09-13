/**
 * Fame Detector UI.
 *
 * Posts to /api/check on the same origin (see api/server.js), which forwards
 * to the n8n workflow. A check fans out to four external sources and takes
 * 3-10 seconds, so the loading state reports which stage it is in rather than
 * showing an opaque spinner.
 */
(function () {
  'use strict';

  const form = document.getElementById('search');
  const input = document.getElementById('name');
  const go = document.getElementById('go');
  const hint = document.getElementById('name-hint');
  const chips = document.getElementById('chips');
  const result = document.getElementById('result');
  const aside = document.getElementById('aside');
  const footMeta = document.getElementById('foot-meta');
  const connDot = document.querySelector('#conn .dot');
  const connText = document.getElementById('conn-text');
  const routeSegs = Array.from(document.querySelectorAll('.seg'));

  let via = 'n8n';
  let busy = false;

  const DEFAULT_HINT =
    'First and last name required. Aliases resolve too — try “The Rock”.';

  /** Rough stage timings, matched to the real pipeline order. */
  const STEPS = [
    [0, 'Dispatching to n8n'],
    [1400, 'Resolving identity on Wikidata'],
    [3800, 'Reading Wikipedia pageviews'],
    [6800, 'Scanning news coverage'],
    [9500, 'Scoring evidence']
  ];

  const SIGNALS = [
    ['socialPresence', 'Social media presence'],
    ['wikipediaPageviews', 'Wikipedia pageviews'],
    ['newsCoverage', 'News coverage'],
    ['searchPresence', 'Web search presence'],
    ['knowledgeGraph', 'Knowledge Graph'],
    ['identityConfidence', 'Identity confidence'],
    ['wikidataNotability', 'Wikidata notability'],
    ['wikipediaPresence', 'Wikipedia article']
  ];

  // ---------------------------------------------------------------- utils

  const ESCAPES = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };

  /** Everything rendered originates from third-party APIs. Escape it all. */
  function esc(value) {
    if (value === null || value === undefined) return '';
    return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);
  }

  function words(value) {
    return String(value || '').replace(/_/g, ' ');
  }

  function num(value) {
    if (value === null || value === undefined || !isFinite(value)) return '—';
    return Number(value).toLocaleString('en-US');
  }

  function compact(value) {
    if (value === null || value === undefined || !isFinite(value)) return '—';
    if (value < 100000) return num(value);
    return new Intl.NumberFormat('en-US', {
      notation: 'compact',
      maximumFractionDigits: 1
    }).format(value);
  }

  function clock() {
    return new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit'
    });
  }

  function verdictClass(verdict) {
    if (verdict === 'FAMOUS') return 'is-famous';
    if (verdict === 'AMBIGUOUS') return 'is-review';
    if (verdict === 'ERROR') return 'is-error';
    return '';
  }

  // ------------------------------------------------------------ fragments

  function panel(title, note, bodyHtml) {
    return `
      <section class="panel">
        <div class="panel-head">
          <h2>${esc(title)}</h2>
          ${note ? `<span class="panel-note">${esc(note)}</span>` : ''}
        </div>
        ${bodyHtml}
      </section>`;
  }

  function signalRows(fame) {
    let rows = '';
    for (const [key, label] of SIGNALS) {
      const signal = fame.breakdown[key];
      if (!signal) continue;
      const pct = signal.max
        ? Math.max(
            0,
            Math.min(100, Math.round((signal.points / signal.max) * 100))
          )
        : 0;
      rows += `
        <tr>
          <th scope="row">${esc(label)}</th>
          <td class="num">${esc(signal.points)}/${esc(signal.max)}</td>
          <td class="meter">
            <span class="meter ${pct < 100 ? 'is-partial' : ''}">
              <i style="width:${pct}%"></i>
            </span>
          </td>
        </tr>`;
    }
    return rows;
  }

  // ------------------------------------------------------------- states

  let stepTimer = null;
  let tickTimer = null;

  function renderEmpty() {
    aside.innerHTML = '';
    result.innerHTML = panel(
      'No check run',
      null,
      `<div class="empty">
         <h2>Enter a name to begin</h2>
         <p>
           Resolves the person across Wikidata, Wikipedia, search and news,
           then scores public prominence out of 100 against a threshold of 60.
         </p>
       </div>`
    );
  }

  function renderLoading() {
    result.setAttribute('aria-busy', 'true');
    aside.innerHTML = '';

    let skeletons = '';
    for (let i = 0; i < 5; i++) {
      skeletons += `<tr>
        <th scope="row"><span class="skeleton" style="width:${
          40 + ((i * 13) % 30)
        }%;display:block"></span></th>
        <td></td>
        <td><span class="skeleton" style="display:block"></span></td>
      </tr>`;
    }

    result.innerHTML = `
      <section class="panel">
        <div class="progress"></div>
        <div class="loading">
          <span class="loading-step" id="step">${esc(STEPS[0][1])}</span>
          <span class="loading-elapsed" id="elapsed">0.0s</span>
        </div>
        <table class="table"><tbody>${skeletons}</tbody></table>
      </section>`;

    const started = Date.now();
    const stepEl = document.getElementById('step');
    const elapsedEl = document.getElementById('elapsed');

    stepTimer = setInterval(() => {
      const elapsed = Date.now() - started;
      let label = STEPS[0][1];
      for (const [at, text] of STEPS) {
        if (elapsed >= at) label = text;
      }
      stepEl.textContent = label;
    }, 250);

    tickTimer = setInterval(() => {
      elapsedEl.textContent = `${((Date.now() - started) / 1000).toFixed(1)}s`;
    }, 100);
  }

  function stopLoading() {
    clearInterval(stepTimer);
    clearInterval(tickTimer);
    stepTimer = null;
    tickTimer = null;
    result.setAttribute('aria-busy', 'false');
  }

  // ------------------------------------------------------------- result

  function renderResult(data) {
    const verdict = data.verdict || 'UNKNOWN';
    const person = data.person || null;
    const fame = data.fame || null;
    const evidence = data.evidence || null;
    const decision = data.decision || {};
    const meta = data.meta || {};

    const who = person
      ? person.canonicalName || person.name
      : (data.input && data.input.fullName) || 'Unknown';

    const degraded =
      (fame && fame.degradedSources) ||
      (evidence && evidence.degradedSources) ||
      [];

    let html = '';

    // --- assessment -------------------------------------------------
    let aliasHtml = '';
    const aliases = (person && person.aliases) || [];
    if (aliases.length) {
      aliasHtml = `<div class="aliases" style="margin-top:12px">${aliases
        .slice(0, 8)
        .map((a) => `<span class="alias">${esc(a)}</span>`)
        .join('')}</div>`;
    }

    html += panel(
      'Assessment',
      meta.durationMs !== undefined
        ? `${(meta.durationMs / 1000).toFixed(1)}s`
        : null,
      `<div class="subject">
         <div>
           <h3 class="subject-name">${esc(who)}</h3>
           <p class="subject-desc">${esc(
             person && person.description
               ? person.description
               : 'No description available for this name.'
           )}</p>
           ${aliasHtml}
         </div>
         <div class="subject-actions">
           <span class="verdict ${verdictClass(verdict)}">${esc(
             words(verdict)
           )}</span>
         </div>
       </div>`
    );

    // --- notes -------------------------------------------------------
    if (data.reason || degraded.length) {
      let body = '<div class="panel-body">';
      if (data.reason) {
        body += `<p class="reason">${esc(data.reason)}</p>`;
      }
      if (degraded.length) {
        body += `
          <div class="alert" style="margin-top:${data.reason ? '12px' : '0'}">
            <span>
              <b>Partial data.</b> ${esc(degraded.join(', '))} did not respond —
              the score is renormalised across the ${8 - degraded.length} of 8
              signals that did.
            </span>
          </div>`;
      }
      body += '</div>';
      html += panel('Notes', null, body);
    }

    // --- social accounts ----------------------------------------------
    const social = data.social;
    if (social && Object.keys(social).length) {
      const PLATFORMS = {
        instagram: 'Instagram',
        tiktok: 'TikTok',
        twitter: 'X / Twitter',
        youtube: 'YouTube',
        linkedin: 'LinkedIn'
      };
      let rows = '';
      for (const [platform, entry] of Object.entries(social)) {
        const followers =
          entry.followers !== undefined
            ? compact(entry.followers)
            : entry.subscribers !== undefined
              ? compact(entry.subscribers)
              : null;
        const detail = [
          followers !== null ? `${followers} followers` : null,
          entry.verified ? 'verified' : null
        ]
          .filter(Boolean)
          .join(' · ');
        // A Wikidata YouTube claim carries a channel ID instead of a handle
        // until SocialCrawl resolves it, so username can legitimately be
        // null - never render "@null".
        const handle = entry.username
          ? `@${esc(entry.username)}`
          : `<span class="mono">${esc(entry.channelId || 'unknown')}</span>`;
        rows += `
          <tr>
            <th scope="row">${esc(PLATFORMS[platform] || platform)}</th>
            <td>${handle}</td>
            <td class="mono">${esc(detail || `confidence ${Math.round((entry.confidence || 0) * 100)}%`)}</td>
          </tr>`;
      }
      html += panel(
        'Social accounts',
        data.socialScore !== null && data.socialScore !== undefined
          ? `social score ${data.socialScore} / 35`
          : null,
        `<table class="table"><tbody>${rows}</tbody></table>`
      );
    }

    // --- signals -----------------------------------------------------
    if (fame && fame.breakdown) {
      const responded = 7 - degraded.length;
      html += panel(
        'Signals',
        `${responded} of 8 responded`,
        `<table class="table"><tbody>${signalRows(fame)}</tbody></table>`
      );
    }

    // --- evidence ----------------------------------------------------
    if (evidence) {
      const top =
        evidence.wikidata && evidence.wikidata.top
          ? evidence.wikidata.top[0]
          : null;

      const stats = [
        [
          compact(evidence.pageviews && evidence.pageviews.totalViews),
          'Wikipedia views / 12 mo'
        ],
        [
          compact(evidence.news && evidence.news.totalArticles),
          'News articles / 30 d'
        ],
        [
          compact(evidence.search && evidence.search.totalResults),
          'Search results'
        ],
        [top ? num(top.languageEditions) : '—', 'Wikipedia languages']
      ];

      let body = '<div class="panel-body"><div class="stats">';
      for (const [value, label] of stats) {
        body += `
          <div class="stat">
            <div class="stat-num">${esc(value)}</div>
            <div class="stat-label">${esc(label)}</div>
          </div>`;
      }
      body += '</div>';

      const headlines = (evidence.news && evidence.news.topHeadlines) || [];
      if (headlines.length) {
        body += '<ul class="headlines">';
        for (const headline of headlines.slice(0, 4)) {
          body += `
            <li>
              <span class="src">${esc(headline.source)}</span>
              <span>${esc(headline.title)}</span>
            </li>`;
        }
        body += '</ul>';
      }

      html += panel('Evidence', null, `${body}</div>`);
    }

    result.innerHTML = html;

    // --- side rail ---------------------------------------------------
    const threshold =
      decision.threshold !== undefined ? Number(decision.threshold) : 60;
    const score = fame ? Number(fame.score) || 0 : null;

    let side = `
      <section class="panel score-panel">
        <div class="panel-head"><h2>Prominence score</h2></div>
        <div class="panel-body">
          <div class="score-value">
            <b>${score === null ? '—' : esc(score)}</b>
            <span>/ 100</span>
          </div>
          <p class="score-class">${
            fame ? esc(words(fame.classification)) : 'Not scored'
          }</p>
          <div class="score-meter">
            <i style="width:${score === null ? 0 : Math.min(100, score)}%"></i>
          </div>
          <div class="score-threshold">
            <span style="left:${threshold}%">threshold ${esc(threshold)}</span>
          </div>
        </div>
      </section>`;

    const rows = [
      ['Route', data.route === 'api' ? 'Direct API' : 'n8n workflow'],
      ['Resolution', meta.resolution ? words(meta.resolution) : '—'],
      [
        'Identity',
        person && person.confidence !== undefined && person.confidence !== null
          ? `${Math.round(person.confidence * 100)}%`
          : '—'
      ],
      ['Coverage', fame ? `${Math.round((fame.coverage || 0) * 100)}%` : '—'],
      ['Reliable', fame ? (fame.reliable ? 'Yes' : 'No') : '—'],
      ['Wikidata', person && person.wikidataId ? person.wikidataId : '—'],
      ['Checked', clock()]
    ];

    let details = '<dl class="details">';
    for (const [label, value] of rows) {
      const isLink = label === 'Wikidata' && value !== '—';
      details += `
        <div>
          <dt>${esc(label)}</dt>
          <dd>${
            isLink
              ? `<a href="https://www.wikidata.org/wiki/${esc(
                  value
                )}" target="_blank" rel="noopener noreferrer">${esc(value)}</a>`
              : esc(value)
          }</dd>
        </div>`;
    }
    details += '</dl>';

    side += panel(
      'Run details',
      null,
      `<div class="panel-body">${details}</div>`
    );
    aside.innerHTML = side;

    footMeta.textContent = `Last check ${clock()} · ${
      data.route === 'api' ? 'direct API' : 'n8n workflow'
    }${meta.durationMs !== undefined ? ` · ${(meta.durationMs / 1000).toFixed(1)}s` : ''}`;
  }

  function renderError(message, detail) {
    result.innerHTML = panel(
      'Assessment',
      null,
      `<div class="subject">
         <div>
           <h3 class="subject-name">Check failed</h3>
           <p class="subject-desc">No result was returned for this request.</p>
         </div>
         <div class="subject-actions">
           <span class="verdict is-error">error</span>
         </div>
       </div>
       <div class="panel-body">
         <div class="alert is-error"><span><b>${esc(message)}</b></span></div>
         ${
           detail
             ? `<p class="reason" style="margin-top:10px">${esc(detail)}</p>`
             : ''
         }
       </div>`
    );
    aside.innerHTML = '';
  }

  // ------------------------------------------------------------ request

  function setBusy(state) {
    busy = state;
    go.disabled = state;
    document.body.classList.toggle('is-busy', state);
  }

  function check(name) {
    if (busy) return;

    const trimmed = String(name || '').trim();

    if (trimmed.split(/\s+/).length < 2) {
      input.classList.add('is-invalid');
      hint.textContent =
        'A name needs a first and last part — try “Ada Lovelace”.';
      hint.classList.add('is-error');
      input.focus();
      return;
    }

    input.classList.remove('is-invalid');
    hint.textContent = DEFAULT_HINT;
    hint.classList.remove('is-error');

    setBusy(true);
    renderLoading();

    fetch(`/api/check?via=${encodeURIComponent(via)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: trimmed })
    })
      .then(async (response) => {
        let body = null;
        try {
          body = await response.json();
        } catch {
          body = { error: 'The server returned an unreadable response.' };
        }
        return { ok: response.ok, body };
      })
      .then(({ ok, body }) => {
        stopLoading();

        if (!ok && body && body.error) {
          renderError(body.error, body.details || null);
          footMeta.textContent = `Failed at ${clock()}`;
          return;
        }

        renderResult(body || {});
      })
      .catch((error) => {
        stopLoading();
        renderError(
          'Could not reach the Fame Detector service.',
          error && error.message ? error.message : null
        );
        footMeta.textContent = `Failed at ${clock()}`;
      })
      .finally(() => {
        setBusy(false);
      });
  }

  function refreshStatus() {
    fetch('/health')
      .then((response) => (response.ok ? response.json() : null))
      .then((health) => {
        if (!health) throw new Error('unhealthy');
        connDot.className = 'dot is-ok';
        connText.textContent = `API online · threshold ${
          health.config ? health.config.fameThreshold : 60
        }`;
      })
      .catch(() => {
        connDot.className = 'dot is-bad';
        connText.textContent = 'API unreachable';
      });
  }

  // --------------------------------------------------------------- wire

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    check(input.value);
  });

  chips.addEventListener('click', (event) => {
    const chip = event.target.closest('.sample');
    if (!chip) return;
    input.value = chip.dataset.name;
    check(chip.dataset.name);
  });

  for (const seg of routeSegs) {
    seg.addEventListener('click', () => {
      via = seg.dataset.via;
      for (const other of routeSegs) {
        const active = other === seg;
        other.classList.toggle('is-active', active);
        other.setAttribute('aria-checked', active ? 'true' : 'false');
      }
    });
  }

  document.addEventListener('keydown', (event) => {
    if (event.key === '/' && document.activeElement !== input) {
      event.preventDefault();
      input.focus();
      input.select();
    }
  });

  renderEmpty();
  refreshStatus();
  input.focus();
})();
