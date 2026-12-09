'use strict';

// EVENT_GROUPS, ALL_EVENTS, validation, recommendation mode, pipeline and recommendation-type
// analysis are provided by shared.js; SnowplowParser by snowplow-parser.js (both loaded first).

// ── State ────────────────────────────────────────────────────────────────────

let allEvents = [];          // ACDL + sendBeacon events forwarded from the background worker
let networkEvents = [];      // Snowplow beacons read from chrome.devtools.network
let recsCalls = [];          // Recommendations API calls (/precs/recommendations, /precs/preconfigured)
let collectorRequests = [];  // Snowplow collector requests (tp2) with HTTP status
let navCounter = 0;          // bumped on every navigation; groups requests into page loads
let knownUnitIds = new Set();// unit ids returned by the Recommendations API

const ui = {
    tab: 'events',
    selectedEventId: null,
    occurrence: {},   // eventId → selected occurrence index
    filter: 'all',    // all | issues | missing
    query: '',
    open: {},         // `${eventId}:${contextKey}` → user-toggled open state of a context card
    rawOpen: false
};

const tabId = chrome.devtools.inspectedWindow.tabId;
const $ = id => document.getElementById(id);

// ── DOM helpers ──────────────────────────────────────────────────────────────

// h('div', { class: 'x', onclick: fn, 'aria-label': 'y' }, 'text', childNode, [more])
function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
    }
    const add = kid => {
        if (kid == null || kid === false) return;
        if (Array.isArray(kid)) kid.forEach(add);
        else el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    };
    kids.forEach(add);
    return el;
}

function clear(el) { while (el.firstChild) el.removeChild(el.firstChild); }

let toastTimer;
function toast(message) {
    const t = $('toast');
    t.textContent = message;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

function copyText(text, message) {
    const done = () => toast(message || 'Copied');
    const fallback = () => {
        const ta = h('textarea', { 'aria-hidden': 'true', style: 'position:fixed;opacity:0' });
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); done(); } catch (_) { toast('Copy failed'); }
        ta.remove();
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
    } else {
        fallback();
    }
}

// ── Status vocabulary (icon + text, never colour alone) ──────────────────────

const STATUS = {
    ok:       { icon: '✓', label: 'Valid' },
    issues:   { icon: '!', label: 'Has issues' },
    rejected: { icon: '✕', label: 'Rejected by data store' },
    missing:  { icon: '–', label: 'Not seen' }
};

function statusIcon(state) {
    const s = STATUS[state] || STATUS.missing;
    return h('span', { class: `status-icon ${state}`, 'aria-hidden': 'true', text: s.icon });
}

function statusBadge(state) {
    const s = STATUS[state] || STATUS.missing;
    return h('span', { class: `badge ${state}` }, h('span', { 'aria-hidden': 'true', text: s.icon }), s.label);
}

// Dashboard / recommendation-type event states
const EVENT_STATE = {
    ok:               { glyph: '✓', label: 'sent' },
    warn:             { glyph: '!', label: 'sent, with findings' },
    rejected:         { glyph: '✕', label: 'rejected by the data store' },
    missing:          { glyph: '–', label: 'not captured' },
    'datalayer-only': { glyph: '◐', label: 'fired in the data layer, no collector beacon seen' }
};

function eventChip(name, state) {
    const s = EVENT_STATE[state] || EVENT_STATE.missing;
    return h('span', { class: `chip ${state}`, title: `${name}: ${s.label}` },
        h('span', { 'aria-hidden': 'true', text: s.glyph }), name,
        h('span', { class: 'visually-hidden', text: ` (${s.label})` }));
}

function callout(level, ...kids) {
    const glyph = { ok: '✓', warn: '!', danger: '✕', info: 'i' }[level] || 'i';
    return h('div', { class: `callout ${level}` },
        h('span', { class: `status-icon ${level}`, 'aria-hidden': 'true', text: glyph }),
        h('div', { class: 'callout-body' }, kids));
}

// ── Analysis helpers ─────────────────────────────────────────────────────────

function buildEventMap() {
    const map = new Map();
    for (const ev of [...allEvents, ...networkEvents]) {
        if (!map.has(ev.event)) map.set(ev.event, []);
        map.get(ev.event).push(ev);
    }
    return map;
}

const hasAnyEvents = () => allEvents.length > 0 || networkEvents.length > 0;

function eventStatus(occs, ec) {
    if (!occs.length) return 'missing';
    const r = validateOccurrence(ec, occs[occs.length - 1], knownUnitIds);
    return r.willBeRejected ? 'rejected' : r.hasIssues ? 'issues' : 'ok';
}

function occurrenceSource(occ) {
    if (occ.source === 'snowplow') return 'Network request (tp2)';
    if (occ.source === 'snowplow-beacon') return 'sendBeacon call';
    return 'Data layer (ACDL)';
}

function pipelineAnalysis() {
    const occurrences = [...allEvents, ...networkEvents];
    return {
        collector: analyzeCollector(collectorRequests, occurrences),
        mode: analyzeRecsMode(recsCalls, occurrences, parseAdminUnitIds($('adminUnitIds') ? $('adminUnitIds').value : localStorage.getItem('adminUnitIds')))
    };
}

// ── Render scheduling ────────────────────────────────────────────────────────

let renderQueued = false;
function render() {
    if (renderQueued) return;
    renderQueued = true;
    requestAnimationFrame(() => { renderQueued = false; renderNow(); });
}

function renderNow() {
    const eventMap = buildEventMap();
    knownUnitIds = collectApiUnitIds(eventMap.get('recs-api-response-received'));

    if (!ui.selectedEventId) {
        const first = ALL_EVENTS.find(ec => (eventMap.get(ec.acdlEvent) || []).length > 0) || ALL_EVENTS[0];
        ui.selectedEventId = first.id;
    }

    const analysis = pipelineAnalysis();
    renderSummary(eventMap);
    renderPipelineBadge(analysis);

    if (ui.tab === 'events') { renderSidebar(eventMap); renderDetail(eventMap); }
    else if (ui.tab === 'pipeline') renderPipeline(eventMap, analysis);
    else renderTypes(eventMap);
}

// ── Header summary ───────────────────────────────────────────────────────────

function renderSummary(eventMap) {
    const total = ALL_EVENTS.length;
    let fired = 0, issues = 0, rejected = 0;
    for (const ec of ALL_EVENTS) {
        const occs = eventMap.get(ec.acdlEvent) || [];
        if (!occs.length) continue;
        fired++;
        const st = eventStatus(occs, ec);
        if (st === 'rejected') rejected++;
        else if (st === 'issues') issues++;
    }
    const root = $('summary');
    clear(root);
    root.appendChild(h('span', { class: 'badge count', title: 'Events seen out of the events this tool tracks' }, `${fired} / ${total} seen`));
    root.appendChild(h('span', { class: 'meter', role: 'progressbar', 'aria-label': 'Events seen', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(fired) },
        h('span', { style: `width:${(fired / total) * 100}%` })));
    if (rejected) root.appendChild(h('span', { class: 'badge rejected', title: 'Events the data store would reject' }, '✕ ', `${rejected} rejected`));
    if (issues) root.appendChild(h('span', { class: 'badge issues', title: 'Events with data integrity findings' }, '! ', `${issues} with issues`));
}

function renderPipelineBadge(analysis) {
    const warnings = [...analysis.collector.flags, ...analysis.mode.flags].filter(f => f.level === 'warn').length;
    const badge = $('pipelineBadge');
    badge.hidden = warnings === 0;
    badge.textContent = String(warnings);
    badge.title = `${warnings} warning${warnings === 1 ? '' : 's'} on the Dashboard tab`;
}

// ── Events tab: sidebar ──────────────────────────────────────────────────────

function renderSidebar(eventMap) {
    const list = $('eventList');
    const hadFocus = list.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    const q = ui.query.trim().toLowerCase();
    clear(list);

    let shown = 0;
    for (const group of EVENT_GROUPS) {
        const items = group.events.filter(ec => {
            const st = eventStatus(eventMap.get(ec.acdlEvent) || [], ec);
            if (ui.filter === 'issues' && st !== 'issues' && st !== 'rejected') return false;
            if (ui.filter === 'missing' && st !== 'missing') return false;
            return !q || ec.label.toLowerCase().includes(q) || ec.acdlEvent.toLowerCase().includes(q);
        });
        if (!items.length) continue;

        list.appendChild(h('li', { class: 'group-title', role: 'presentation' }, group.group));
        for (const ec of items) {
            shown++;
            const occs = eventMap.get(ec.acdlEvent) || [];
            const st = eventStatus(occs, ec);
            const selected = ui.selectedEventId === ec.id;
            list.appendChild(h('li', {},
                h('button', {
                    class: 'event-item', type: 'button', 'data-id': ec.id,
                    'aria-current': selected ? 'true' : null,
                    tabindex: selected ? '0' : '-1',
                    onclick: () => { ui.selectedEventId = ec.id; ui.rawOpen = false; render(); }
                },
                statusIcon(st),
                h('span', { class: 'names' },
                    h('span', { class: 'label', text: ec.label }),
                    h('span', { class: 'key', text: ec.acdlEvent })),
                occs.length ? h('span', { class: 'badge count', title: `${occs.length} captured`, text: String(occs.length) }) : null,
                h('span', { class: 'visually-hidden', text: STATUS[st].label }))));
        }
    }

    if (!shown) list.appendChild(h('li', { class: 'list-empty', text: 'No events match this filter.' }));
    if (!list.querySelector('[tabindex="0"]')) {
        const first = list.querySelector('.event-item');
        if (first) first.tabIndex = 0;
    }
    if (hadFocus) {
        const again = list.querySelector(`[data-id="${hadFocus}"]`);
        if (again) again.focus();
    }
}

// ── Events tab: detail ───────────────────────────────────────────────────────

function renderDetail(eventMap) {
    const root = $('detail');
    const ec = ALL_EVENTS.find(e => e.id === ui.selectedEventId);
    const occs = ec ? (eventMap.get(ec.acdlEvent) || []) : [];
    const key = `${ui.selectedEventId}:${ui.occurrence[ui.selectedEventId] ?? 'last'}`;
    const keepScroll = root.dataset.key === key ? root.scrollTop : 0;
    root.dataset.key = key;
    clear(root);

    if (!ec) return;

    if (!hasAnyEvents() && collectorRequests.length === 0 && recsCalls.length === 0) {
        root.appendChild(welcome());
        return;
    }

    if (occs.length && (ui.occurrence[ec.id] == null || ui.occurrence[ec.id] >= occs.length)) ui.occurrence[ec.id] = occs.length - 1;
    const idx = ui.occurrence[ec.id];
    const occ = occs[idx];

    // The header reflects the selected occurrence, so it always agrees with the banner and cards below
    const result = occs.length ? validateOccurrence(ec, occ, knownUnitIds) : null;
    const st = !result ? 'missing' : result.willBeRejected ? 'rejected' : result.hasIssues ? 'issues' : 'ok';
    root.appendChild(h('div', { class: 'detail-head' },
        statusIcon(st),
        h('div', { class: 'grow' },
            h('h2', { text: ec.label }),
            h('div', { class: 'sub', text: ec.acdlEvent })),
        statusBadge(st)));

    if (!occs.length) {
        root.appendChild(missingGuide(ec));
        return;
    }

    if (occs.length > 1) {
        root.appendChild(h('div', { class: 'occ-bar' },
            h('span', { class: 'section-title', style: 'margin:0', text: 'Occurrence' }),
            h('div', { class: 'segmented', role: 'group', 'aria-label': 'Occurrence' },
                occs.map((o, i) => h('button', {
                    type: 'button', 'aria-pressed': String(i === idx),
                    onclick: () => { ui.occurrence[ec.id] = i; render(); }
                }, `#${i + 1} ${new Date(o.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`)))));
    }

    if (result.willBeRejected) {
        root.appendChild(callout('danger',
            h('div', { class: 'callout-title', text: 'This event will be rejected by the data store' }),
            h('div', { text: 'The collector answers "200 ok", but enrichment moves the event to the bad bucket, so it never reaches the dashboards. Fix:' }),
            h('ul', { class: 'issue-list' }, [...new Set(result.rejections)].map(m => h('li', { class: 'reject mono', text: m })))));
    }
    if (occs.every(o => !isSnowplowOccurrence(o)) && !result.willBeRejected) {
        root.appendChild(callout('info', h('div', { class: 'callout-title', text: 'Seen in the data layer only' }),
            h('div', { text: 'No collector request carrying this event was captured. If cookie consent is required, accept it; an ad blocker or a Content-Security-Policy can also stop the beacon. See the Dashboard tab.' })));
    }

    root.appendChild(h('div', { class: 'section-title', text: 'Context validation' }));
    for (const cr of result.contextResults) root.appendChild(contextCard(ec, occ, cr));

    if (occ.url) {
        root.appendChild(h('div', { class: 'section-title', text: 'Captured on' }));
        root.appendChild(h('div', { class: 'url-row' }, occ.url, h('div', { class: 'note', text: `Source: ${occurrenceSource(occ)}` })));
    }

    const rawText = JSON.stringify(occ.eventInfo, null, 2);
    const raw = h('details', { class: 'raw', open: ui.rawOpen || null, ontoggle: e => { ui.rawOpen = e.target.open; e.target.querySelector('summary').textContent = e.target.open ? 'Hide raw JSON' : 'Show raw JSON'; } },
        h('summary', { class: 'btn small', text: ui.rawOpen ? 'Hide raw JSON' : 'Show raw JSON' }),
        h('pre', { class: 'raw-pre', text: rawText }));
    root.appendChild(h('div', { class: 'raw-head' },
        h('span', { class: 'section-title', text: 'Raw data' }),
        h('button', { class: 'btn small', type: 'button', onclick: () => copyText(rawText, 'Event JSON copied'), text: 'Copy JSON' })));
    root.appendChild(raw);

    root.scrollTop = keepScroll;
}

function contextCard(ec, occ, cr) {
    const state = !cr.present ? 'missing' : cr.rejected ? 'rejected' : cr.issues.length ? 'issues' : 'ok';
    const stateText = !cr.present ? 'missing' : cr.rejected ? 'rejected by data store'
        : cr.issues.length ? `${cr.issues.length} issue${cr.issues.length > 1 ? 's' : ''}` : 'valid';
    const stateKey = `${ec.id}:${cr.key}`;
    const defaultOpen = state !== 'ok';
    const isOpen = stateKey in ui.open ? ui.open[stateKey] : defaultOpen;

    const body = h('div', { class: 'ctx-body' });
    if (cr.issues.length) {
        body.appendChild(h('ul', { class: 'issue-list' }, cr.issues.map(i =>
            h('li', { class: i.startsWith('Rejected by the data store') ? 'reject' : i.startsWith('Check') ? 'check' : '', text: i }))));
    }
    if (cr.present) {
        const rows = flattenContext(occ.eventInfo[cr.key]);
        if (rows.length) {
            body.appendChild(h('dl', { class: 'kv' }, rows.map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])));
        }
    } else {
        body.appendChild(h('div', { class: 'note', text: `This event should carry the ${cr.label} context.` }));
    }

    return h('details', {
        class: `ctx ${state}`, open: isOpen || null,
        ontoggle: e => {
            if (e.target.open === defaultOpen) delete ui.open[stateKey]; else ui.open[stateKey] = e.target.open;
        }
    },
    h('summary', {}, statusIcon(state), h('span', { class: 'name', text: cr.label }),
        h('span', { class: `badge ${state}`, text: stateText })),
    body);
}

function flattenContext(obj, prefix) {
    if (!obj || typeof obj !== 'object') return [];
    const rows = [];
    for (const [k, v] of Object.entries(obj)) {
        const fullKey = prefix ? `${prefix}.${k}` : k;
        if (Array.isArray(v)) {
            if (v.length === 0) rows.push([fullKey, '[]']);
            else if (v.every(item => item === null || typeof item !== 'object')) rows.push([fullKey, v.map(item => item == null ? '—' : String(item)).join(', ')]);
            else v.forEach((item, i) => {
                if (item !== null && typeof item === 'object') rows.push(...flattenContext(item, `${fullKey}[${i}]`));
                else rows.push([`${fullKey}[${i}]`, item == null ? '—' : String(item)]);
            });
        } else if (v !== null && typeof v === 'object') {
            rows.push(...flattenContext(v, fullKey));
        } else {
            rows.push([fullKey, v == null ? '—' : String(v)]);
        }
    }
    return rows;
}

function missingGuide(ec) {
    const guide = EVENT_GUIDE[ec.acdlEvent] || {};
    const columns = dashboardColumnsUsing(ec.acdlEvent);
    const ctxLabels = ec.contexts.map(c => (CONTEXT_VALIDATORS[c] || {}).label || c);

    const steps = h('ol', {},
        h('li', { text: 'Accept the cookie banner. With Cookie Restriction Mode enabled nothing is collected before consent; also disable ad blockers.' }),
        h('li', { text: 'Reload the page with DevTools open, then repeat the shopper action that should publish the event.' }),
        h('li', { text: guide.snippet
            ? 'If the event is still missing, the storefront code is not publishing it. Publish it with the Storefront Events SDK (example below).'
            : 'If the event is still missing, the storefront code is not publishing it. Publish it with the Storefront Events SDK (see the documentation link below).' }));

    const card = h('div', { class: 'guide' },
        callout('warn', h('div', { class: 'callout-title', text: 'Not captured on this tab yet' }), steps),
        h('div', { class: 'card' },
            h('header', {}, h('h3', { text: 'What this event needs' })),
            h('div', { class: 'card-body stack' },
                h('div', {}, h('strong', { text: 'Required contexts: ' }), ctxLabels.join(', ')),
                h('div', { class: 'note', style: 'margin:0', text: 'The Page and Storefront contexts are set once at page level, not per event.' }),
                columns.length ? h('div', {}, h('strong', { text: 'Needed for dashboard columns: ' }), columns.join(', ')) : null,
                guide.note ? h('div', { text: guide.note }) : null)));

    if (guide.snippet) {
        card.appendChild(h('div', { class: 'card' },
            h('header', {}, h('h3', { text: 'How to publish it' })),
            h('div', { class: 'card-body' },
                h('div', { class: 'snippet' },
                    h('pre', { text: `const mse = window.magentoStorefrontEvents;\n\n${guide.snippet}` }),
                    h('button', { class: 'btn small', type: 'button', text: 'Copy',
                        onclick: () => copyText(`const mse = window.magentoStorefrontEvents;\n\n${guide.snippet}`, 'Snippet copied') })))));
    }
    card.appendChild(h('div', {}, h('a', { href: eventDocUrl(ec.acdlEvent), target: '_blank', rel: 'noopener noreferrer', text: 'Open the Adobe documentation for this event' })));
    return card;
}

function welcome() {
    return h('div', { class: 'empty' },
        h('h2', { text: 'Waiting for storefront events' }),
        h('p', { text: 'Load a storefront page with this panel open. Events appear here as they are captured.' }),
        h('ol', {},
            h('li', {}, h('span', { class: 'step-num', text: '1' }), h('span', {}, 'Open the page of the storefront you want to check.')),
            h('li', {}, h('span', { class: 'step-num', text: '2' }), h('span', {}, 'Accept the cookie banner and disable ad blockers — events are not sent before consent.')),
            h('li', {}, h('span', { class: 'step-num', text: '3' }), h('span', {}, 'Reload the page so the panel sees the requests, then browse, click a recommendation, add to cart.'))));
}

// ── Dashboard tab (internal id: pipeline) ─────────────────────────────────────────────────────────────

let pipelineShell = null;

function flagRows(flags) {
    const map = { ok: 'ok', warn: 'warn', info: 'info' };
    return flags.map(f => callout(map[f.level] || 'info', h('span', { text: f.text })));
}

function renderPipeline(eventMap, analysis) {
    if (!pipelineShell) {
        // Built once so the Commerce Admin unit id textarea keeps focus and its text while typing
        const ta = h('textarea', {
            id: 'adminUnitIds', class: 'admin-ids', 'aria-label': 'Commerce Admin unit IDs', spellcheck: 'false',
            placeholder: '975985e6-5394-4750-a9fa-c3ef128af9d5',
            oninput: e => { localStorage.setItem('adminUnitIds', e.target.value); render(); }
        });
        ta.value = localStorage.getItem('adminUnitIds') || '';
        pipelineShell = {
            collector: h('div', { class: 'stack' }),
            readiness: h('div', {}),
            mode: h('div', { class: 'stack' }),
            admin: ta
        };
        $('pipelineBody').appendChild(h('p', { class: 'intro' },
            'Events required to populate the statistics of the Product Recommendations dashboard. ',
            h('a', { href: `${STOREFRONT_EVENTS_DOC}#required-dashboard-events-1`, target: '_blank', rel: 'noopener noreferrer', text: 'Required dashboard events — Adobe documentation' }), '.'));
        $('pipelineBody').appendChild(h('div', { class: 'grid' },
            h('section', { class: 'card wide' },
                h('header', {}, h('h2', { text: 'Events required for each dashboard column' })),
                h('div', { class: 'card-body' }, pipelineShell.readiness,
                    h('p', { class: 'note', text: 'Rates the captured input, not the dashboard calculation. "sent" = a collector beacon was seen and valid; "data layer" = fired but no beacon seen. Acceptance by the data store cannot be confirmed from the browser.' }))),
            h('section', { class: 'card' },
                h('header', {}, h('h2', { text: 'Event delivery · collector requests' })),
                h('div', { class: 'card-body' }, pipelineShell.collector)),
            h('section', { class: 'card' },
                h('header', {}, h('h2', { text: 'Unit IDs · recommendations mode' })),
                h('div', { class: 'card-body' }, pipelineShell.mode,
                    h('label', { class: 'field-label', for: 'adminUnitIds', text: 'Commerce Admin unit IDs (optional)' }),
                    h('div', { class: 'note', style: 'margin:0', text: 'One per line or comma separated. Unit IDs in events that are not listed are flagged. Stored in this browser only.' }),
                    pipelineShell.admin))));
    }

    // Collector
    const c = pipelineShell.collector;
    clear(c);
    flagRows(analysis.collector.flags).forEach(n => c.appendChild(n));
    if (analysis.collector.loads.length) {
        c.appendChild(h('table', { class: 'data' },
            h('thead', {}, h('tr', {}, ['Page load', 'Requests', 'Events', 'HTTP status'].map(t => h('th', { scope: 'col', text: t })))),
            h('tbody', {}, analysis.collector.loads.slice(-8).map(l => h('tr', {},
                h('td', { title: l.pageUrl, text: l.pageUrl ? l.pageUrl.replace(/^https?:\/\//, '').slice(0, 52) : '—' }),
                h('td', { class: 'num', text: String(l.requests) }),
                h('td', { class: 'num', text: String(l.events) }),
                h('td', { text: l.statuses }))))));
    }

    // Mode
    const m = pipelineShell.mode;
    clear(m);
    flagRows(analysis.mode.flags).forEach(n => m.appendChild(n));
    if (analysis.mode.units.length) {
        m.appendChild(h('table', { class: 'data' },
            h('thead', {}, h('tr', {}, ['Unit', 'Mode', 'unitId(s)', 'Loads'].map(t => h('th', { scope: 'col', text: t })))),
            h('tbody', {}, analysis.mode.units.map(u => h('tr', {},
                h('td', { text: u.name }),
                h('td', {}, (u.modes.length ? u.modes : ['—']).map(mo => h('span', { class: `badge ${mo === 'custom' ? 'warn' : mo === 'preconfigured' ? 'ok' : 'muted'}`, text: mo }))),
                h('td', { class: 'mono', title: u.ids.join('\n'), text: u.ids.map(shortUnitId).join(', ') }),
                h('td', { class: 'num', text: u.loads ? String(u.loads) : '—' }))))));
    }

    // Readiness
    const r = pipelineShell.readiness;
    clear(r);
    for (const col of analyzeDashboardReadiness(eventMap, knownUnitIds)) {
        r.appendChild(h('div', { class: 'ready-row' },
            h('span', { class: 'col', text: col.column }),
            h('span', { class: `badge ${col.ready ? 'ok' : 'danger'}` }, col.ready ? '✓ Ready' : '✕ Gap'),
            col.events.map(ev => eventChip(ev.name, ev.state)),
            h('span', { class: 'join', text: `join: ${col.join}` })));
    }
}

// ── Recommendation types tab ─────────────────────────────────────────────────

const TYPE_STATUS = {
    ready:      { cls: 'ok',    text: '✓ Events ready' },
    incomplete: { cls: 'warn',  text: '! Incomplete' },
    unseen:     { cls: 'muted', text: '– Not seen' }
};

function renderTypes(eventMap) {
    const root = $('typesBody');
    clear(root);
    const { rows, units } = analyzeRecTypes(eventMap, knownUnitIds, recsCalls);
    const inUse = new Set(units.map(u => u.type && u.type.id).filter(Boolean));

    root.appendChild(h('p', { class: 'intro' },
        'Events used to generate recommendations. Each recommendation type is built from shopper events, and a type only has data to work with when its events reach the data store. ',
        h('a', { href: `${STOREFRONT_EVENTS_DOC}#recommendation-type`, target: '_blank', rel: 'noopener noreferrer', text: 'Recommendation type — Adobe documentation' }), '.'));

    // Units in use
    const unitsCard = h('section', { class: 'card', style: 'margin-bottom:12px' },
        h('header', {}, h('h2', { text: 'Recommendation units on this page' })),
        h('div', { class: 'card-body' },
            units.length
                ? h('table', { class: 'data' },
                    h('thead', {}, h('tr', {}, ['Unit', 'Ranker signal', 'Recommendation type', 'Requested for page'].map(t => h('th', { scope: 'col', text: t })))),
                    h('tbody', {}, units.map(u => h('tr', {},
                        h('td', { text: u.name }),
                        h('td', { class: 'mono', text: u.signals.join(', ') }),
                        h('td', {}, u.type ? u.type.name : h('span', { class: 'badge muted', title: 'Not one of the types in the documentation table', text: 'not in the documentation table' })),
                        h('td', {}, u.pageTypes.join(', ') || '—', ' ',
                            u.pageMatches === false ? h('span', { class: 'badge info', title: 'The documentation lists other pages for this type. Confirm this placement is intended.', text: 'page not in documentation list' }) : null)))))
                : h('div', { class: 'note', style: 'margin:0', text: 'No Recommendations API request with ranker signals captured yet. Reload the page with this panel open to see which recommendation type each unit uses.' })));
    root.appendChild(unitsCard);

    // Types table (variants of one type share the name cell)
    const body = h('tbody', {});
    for (const type of REC_TYPES) {
        const typeRows = rows.filter(r => r.type.id === type.id);
        typeRows.forEach((row, i) => {
            const st = TYPE_STATUS[row.status];
            body.appendChild(h('tr', {},
                i === 0 ? h('td', { rowspan: String(typeRows.length) },
                    h('strong', { text: type.name }),
                    inUse.has(type.id) ? h('div', {}, h('span', { class: 'badge info', text: 'used by a unit here' })) : null) : null,
                h('td', {}, h('div', { class: 'chip-row' }, row.events.map(e => eventChip(e.name, e.state)))),
                h('td', { text: row.pages.join(', ') }),
                h('td', {}, h('span', { class: `badge ${st.cls}`, text: st.text }))));
        });
    }
    root.appendChild(h('section', { class: 'card' },
        h('header', {}, h('h2', { text: 'Events each recommendation type is generated from' })),
        h('div', { class: 'card-body' },
            h('table', { class: 'data' },
                h('thead', {}, h('tr', {}, ['Type', 'Events needed', 'Pages (documentation)', 'Status in this tab'].map(t => h('th', { scope: 'col', text: t })))),
                body),
            h('p', { class: 'note', text: 'Status reflects the events captured in this tab only. Order and add-to-cart events need the matching shopper action first. Ranker signal names other than most_viewed and viewed_viewed are matched by name.' }))));
}

// ── Report ───────────────────────────────────────────────────────────────────

function buildReport() {
    const eventMap = buildEventMap();
    knownUnitIds = collectApiUnitIds(eventMap.get('recs-api-response-received'));
    const analysis = pipelineAnalysis();
    const first = [...allEvents, ...networkEvents].find(e => e.eventInfo && e.eventInfo.storefrontInstanceContext);
    const sf = (first && first.eventInfo.storefrontInstanceContext) || {};
    const lines = ['# Commerce Events Debugger report', '', `Captured: ${new Date().toISOString()}`, ''];

    lines.push('## Storefront', '');
    for (const k of ['environmentId', 'environment', 'storeUrl', 'storefrontTemplate', 'websiteCode', 'storeCode', 'storeViewCode']) {
        if (sf[k] != null) lines.push(`- ${k}: \`${sf[k]}\``);
    }
    if (!first) lines.push('- No storefront-instance context captured');

    lines.push('', '## Events', '', '| Event | Key | Captured | Status |', '|---|---|---:|---|');
    for (const ec of ALL_EVENTS) {
        const occs = eventMap.get(ec.acdlEvent) || [];
        const st = eventStatus(occs, ec);
        const detail = occs.length ? validateOccurrence(ec, occs[occs.length - 1], knownUnitIds) : null;
        lines.push(`| ${ec.label} | \`${ec.acdlEvent}\` | ${occs.length} | ${STATUS[st].label}${detail && detail.rejections.length ? ': ' + [...new Set(detail.rejections)].join('; ') : ''} |`);
    }

    lines.push('', '## Event delivery (collector requests)', '');
    [...analysis.collector.flags].forEach(f => lines.push(`- ${f.text}`));
    analysis.collector.loads.slice(-8).forEach(l => lines.push(`- ${l.pageUrl || '(page)'}: ${l.requests} request(s), ${l.events} event(s), HTTP ${l.statuses}`));

    lines.push('', '## Unit IDs and recommendations mode', '');
    analysis.mode.flags.forEach(f => lines.push(`- ${f.text}`));
    analysis.mode.units.forEach(u => lines.push(`- ${u.name}: ${u.modes.join('/') || '—'}, unitIds: ${u.ids.map(shortUnitId).join(', ')}`));

    lines.push('', '## Dashboard: required events', '', '| Column | Result | Events |', '|---|---|---|');
    for (const col of analyzeDashboardReadiness(eventMap, knownUnitIds)) {
        lines.push(`| ${col.column} | ${col.ready ? 'Ready' : 'Gap'} | ${col.events.map(e => `${e.name}: ${EVENT_STATE[e.state].label}`).join('; ')} |`);
    }

    const { rows, units } = analyzeRecTypes(eventMap, knownUnitIds, recsCalls);
    lines.push('', '## Recommendation types: events used to generate recommendations', '');
    units.forEach(u => lines.push(`- Unit ${u.name}: signal ${u.signals.join(', ')} → ${u.type ? u.type.name : 'not in the documentation table'}${u.pageTypes.length ? ` (page ${u.pageTypes.join(', ')})` : ''}`));
    lines.push('', '| Type | Events | Pages | Status |', '|---|---|---|---|');
    for (const r of rows) lines.push(`| ${r.type.name} | ${r.events.map(e => `${e.name}: ${EVENT_STATE[e.state].label}`).join('; ')} | ${r.pages.join(', ')} | ${TYPE_STATUS[r.status].text.replace(/^\S+ /, '')} |`);
    lines.push('', 'Note: the collector answers 200 even for events the data store rejects later. This report is based on what the browser sent.');
    return lines.join('\n');
}

// ── Tabs, filters, keyboard ──────────────────────────────────────────────────

const TAB_IDS = ['events', 'pipeline', 'types'];

function selectTab(name, focus) {
    ui.tab = name;
    for (const id of TAB_IDS) {
        const btn = $(`tab-btn-${id}`);
        const on = id === name;
        btn.setAttribute('aria-selected', String(on));
        btn.tabIndex = on ? 0 : -1;
        $(`tab-${id}`).hidden = !on;
        if (on && focus) btn.focus();
    }
    render();
}

document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => selectTab(btn.dataset.tab));
    btn.addEventListener('keydown', e => {
        const i = TAB_IDS.indexOf(btn.dataset.tab);
        const next = { ArrowRight: (i + 1) % TAB_IDS.length, ArrowLeft: (i + TAB_IDS.length - 1) % TAB_IDS.length, Home: 0, End: TAB_IDS.length - 1 }[e.key];
        if (next == null) return;
        e.preventDefault();
        selectTab(TAB_IDS[next], true);
    });
});

$('eventSearch').addEventListener('input', e => { ui.query = e.target.value; render(); });

document.querySelectorAll('.segmented button[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
        ui.filter = btn.dataset.filter;
        document.querySelectorAll('.segmented button[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
        render();
    });
});

// Arrow-key navigation inside the event list; selection follows focus
$('eventList').addEventListener('keydown', e => {
    const items = [...$('eventList').querySelectorAll('.event-item')];
    const i = items.indexOf(document.activeElement);
    if (i < 0) return;
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: items.length - 1 }[e.key];
    if (next == null || !items[next]) return;
    e.preventDefault();
    items[next].focus();
    items[next].click();
});

$('copyReportBtn').addEventListener('click', () => copyText(buildReport(), 'Report copied'));

$('clearBtn').addEventListener('click', () => {
    allEvents = []; networkEvents = []; recsCalls = []; collectorRequests = [];
    ui.occurrence = {}; ui.selectedEventId = null; ui.open = {};
    render();
    chrome.runtime.sendMessage({ type: 'CLEAR_EVENTS', tabId });
});

// ── Version + update notice ──────────────────────────────────────────────────

const installedVersion = chrome.runtime.getManifest().version;
$('versionBadge').textContent = 'v' + installedVersion;

(function checkForUpdate() {
    fetch('https://api.github.com/repos/kavingas/storefront-inspector/releases/latest')
        .then(r => r.ok ? r.json() : null)
        .then(data => {
            if (!data || !data.tag_name) return;
            const latest = data.tag_name.replace(/^v/, '');
            const toNum = v => v.split('.').map(Number);
            const [la, lb, lc] = toNum(latest);
            const [ia, ib, ic] = toNum(installedVersion);
            if (!(la > ia || (la === ia && lb > ib) || (la === ia && lb === ib && lc > ic))) return;
            const msg = $('updateBannerMsg');
            clear(msg);
            msg.appendChild(document.createTextNode(`A newer version v${latest} is available. `));
            msg.appendChild(h('a', { href: data.html_url, target: '_blank', rel: 'noopener noreferrer', text: 'Download' }));
            $('updateBanner').hidden = false;
        })
        .catch(() => {});
})();
$('updateBannerDismiss').addEventListener('click', () => { $('updateBanner').hidden = true; });

// ── Background connection (data layer + sendBeacon events) ───────────────────

const port = chrome.runtime.connect({ name: 'devtools-panel' });
port.postMessage({ type: 'INIT', tabId });
port.onMessage.addListener(msg => {
    if (msg.type === 'EVENT_CAPTURED') { allEvents.push(msg.payload); render(); }
    if (msg.type === 'EVENTS_CLEARED') {
        allEvents = []; networkEvents = []; recsCalls = []; collectorRequests = [];
        ui.occurrence = {}; ui.selectedEventId = null; ui.open = {};
        render();
    }
});
chrome.runtime.sendMessage({ type: 'GET_EVENTS', tabId }, response => {
    allEvents = response?.events || [];
    render();
});

// ── Network capture (Snowplow beacons, collector status, Recommendations API) ─
// chrome.devtools.network provides full HAR entries including POST bodies, so beacons are
// read without touching the page. SnowplowParser is shared with injected.js, which catches
// beacons fired right before a navigation.

function extractSnowplowPayloads(entry) {
    if (!SnowplowParser.SP_URL_PATTERN.test(entry.request.url)) return [];
    const paramSets = [];
    if (entry.request.method === 'GET') {
        try { paramSets.push(new Map(new URL(entry.request.url).searchParams)); } catch (_) {}
    } else if (entry.request.method === 'POST') {
        paramSets.push(...SnowplowParser.paramSetsFromPostBody(entry.request.postData?.text));
    }
    const payloads = [];
    for (const params of paramSets) {
        const { eventName, eventInfo, pageUrl } = SnowplowParser.parseSnowplowParams(params);
        if (!eventName) continue;
        payloads.push({ event: eventName, eventInfo, timestamp: Date.now(), url: pageUrl || entry.request.url, source: 'snowplow' });
    }
    return payloads;
}

// A status of 0 means the browser never delivered the beacon (blocked or failed).
function captureCollectorRequest(entry, payloads) {
    if (!SnowplowParser.SP_URL_PATTERN.test(entry.request.url)) return false;
    collectorRequests.push({
        loadKey: entry.pageref || `nav${navCounter}`,
        pageUrl: payloads[0]?.url || '',
        status: entry.response?.status || 0,
        events: payloads.length
    });
    return true;
}

// /precs/recommendations (custom mode) and /precs/preconfigured: units, ranker signals, page type
function captureRecsCall(entry) {
    const mode = recsModeFromUrl(entry.request.url);
    if (!mode || entry.request.method !== 'POST') return false;
    const requestText = entry.request.postData?.text;
    const call = {
        mode,
        loadKey: entry.pageref || `nav${navCounter}`,
        pageType: parseRecsPageType(requestText),
        units: parseRecsUnits(requestText)
    };
    recsCalls.push(call);
    if (typeof entry.getContent === 'function') {
        entry.getContent(content => {
            for (const u of parseRecsUnits(content)) {
                const known = call.units.find(k => k.unitId === u.unitId);
                if (!known) call.units.push(u);
                else if (!known.unitName && u.unitName) known.unitName = u.unitName;
            }
            render();
        });
    }
    return true;
}

chrome.devtools.network.onNavigated.addListener(() => { navCounter++; });

chrome.devtools.network.getHAR(harLog => {
    let added = 0;
    for (const entry of (harLog.entries || [])) {
        const payloads = extractSnowplowPayloads(entry);
        payloads.forEach(p => { networkEvents.push(p); added++; });
        if (captureCollectorRequest(entry, payloads)) added++;
        if (captureRecsCall(entry)) added++;
    }
    if (added > 0) render();
});

chrome.devtools.network.onRequestFinished.addListener(entry => {
    const payloads = extractSnowplowPayloads(entry);
    payloads.forEach(p => networkEvents.push(p));
    const collector = captureCollectorRequest(entry, payloads);
    const recs = captureRecsCall(entry);
    if (collector || recs) render();
});

selectTab('events');
