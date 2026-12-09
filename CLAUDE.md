# Commerce Events Debugger — CLAUDE.md

## Project Purpose

A Google Chrome DevTools extension that intercepts and validates Adobe Commerce storefront events (MSE SDK) and Product Recommendation events in real time. It captures events from two independent sources and validates context data integrity against required fields.

---

## Chrome Extension — File Map

```
chrome-extension/
├── manifest.json         MV3 manifest — declares scripts, permissions, devtools page
├── devtools.html         Entry point registered as devtools_page; loads devtools.js
├── devtools.js           Registers the "Commerce Events" tab in DevTools
├── panel.html            DevTools panel markup — tabs Captured events / Dashboard (internal id `pipeline`) / Recommendation types; loads theme.js, ui.css, panel.css, then shared.js, snowplow-parser.js, panel.js
├── panel.css             Panel layout (grid, sidebar, tables); narrow layout below 720px
├── panel.js              Capture (Source 2 network, recs calls, collector status) + rendering with the h() DOM helper
├── ui.css                Design tokens (light/dark via <html data-theme>) and shared components (btn, badge, chip, callout, card)
├── theme.js              Sets data-theme from chrome.devtools.panels.themeName (panel) or prefers-color-scheme (popup)
├── shared.js             Event registry, validators, pipeline/mode analysis, REC_TYPES, EVENT_GUIDE
├── snowplow-parser.js    Shared Snowplow beacon decode/parse logic (SnowplowParser namespace)
├── injected.js           Runs in MAIN world — patches window.adobeDataLayer and navigator.sendBeacon
├── content.js            Isolated world bridge — postMessage → chrome.runtime
├── background.js         Service worker — stores events per tab, routes to panel
├── popup.html / popup.css / popup.js   Toolbar popup: how to open the panel (static guide + version)
└── docs/img/             README screenshots (demo data, fictional store) and explain-visually diagrams — never use customer data
```

---

## Event Capture — Three Independent Sources

### Source 1: ACDL (Adobe Client Data Layer)

**How it works:**
1. `injected.js` runs in `MAIN` world at `document_start`
2. It patches `window.adobeDataLayer.push` to intercept calls from the MSE SDK
3. Two interception strategies run in parallel:
   - `window.addEventListener('adobeDataLayer:event', ...)` — ACDL v2 DOM event
   - Proxy wrapping of `acdl.push` — catches the deferred-function pattern the MSE SDK uses
4. Captured events are sent via `window.postMessage` to `content.js`
5. `content.js` (isolated world) receives these and calls `chrome.runtime.sendMessage`
6. `background.js` stores them in `chrome.storage.session` keyed by `tab_<tabId>` and forwards to the panel port

**Filtered events in injected.js** (`TRACKED_EVENTS` set):
`page-view`, `product-page-view`, `add-to-cart`, `place-order`, `recs-unit-view`, `recs-unit-impression-render`, `recs-item-click`, `recs-item-add-to-cart-click`

### Source 2: Snowplow Network Beacons

**Why this was added:** The MSE Snowplow plugin sends events as HTTP beacons to the Snowplow collector — a completely separate channel from ACDL. If ACDL interception fails or fires after the beacon, this source catches them.

**How it works (entirely within `panel.js`):**
1. `chrome.devtools.network.getHAR()` — seeds from requests already in the Network panel when DevTools opens
2. `chrome.devtools.network.onRequestFinished` listener — real-time capture for new requests
3. `SnowplowParser.SP_URL_PATTERN` regex matches both GET (`/i?tv=`) and POST (`/tp2`) Snowplow endpoints
4. For GET requests: params read from URL search params
5. For POST requests: body parsed via `SnowplowParser.paramSetsFromPostBody` as `payload_data` JSON (`{ schema: "iglu:.../payload_data/...", data: [...] }`)
6. `ue_px` field (base64url) → decoded → parsed as self-describing event → event name extracted from schema URI path segment
7. `cx` field (base64url) → decoded → parsed as contexts array → each entity mapped to `eventInfo` by converting kebab-case schema name to camelCase key (e.g. `product-context` → `productContext`)
8. Results pushed into `networkEvents[]` array (kept separate from `allEvents[]` to avoid overwrite race condition with `GET_EVENTS` response)

**No extra permissions are needed.** `chrome.devtools.network` is available in all DevTools page contexts without a manifest permission.

**Known gap this source can miss:** if a beacon is fired right before a full-page navigation (e.g. Live Search's `product-click`, which fires a beacon and then immediately navigates to the product page), the DevTools Network domain instrumentation this source depends on can be torn down before `onRequestFinished` reports the request as complete — the event silently never arrives. See Source 3.

### Source 3: `navigator.sendBeacon` Interception (page MAIN world)

**Why this was added:** events fired right before a navigation are exactly what `navigator.sendBeacon` exists for (it guarantees delivery even after the document unloads) — but Source 2's reliance on `chrome.devtools.network.onRequestFinished` can still miss them, because that instrumentation is scoped to the network layer and can be reset around the navigation before it reports completion. Reading the beacon body at the moment the page *calls* `sendBeacon` sidesteps that race entirely: the full payload is already in hand regardless of what happens to the network transfer afterward.

**How it works:**
1. `injected.js` (MAIN world) wraps `navigator.sendBeacon`, preserving the original call/return value
2. If the target URL matches `SnowplowParser.SP_URL_PATTERN`, the beacon body is read asynchronously (`Blob.text()`, `ArrayBuffer` via `TextDecoder`, `URLSearchParams.toString()`, or plain string) and parsed with the same `SnowplowParser.parseSnowplowParams` logic Source 2 uses
3. Parsed events are sent via `window.postMessage` → `content.js` → `background.js`, reusing the exact same `EVENT_CAPTURED` pipeline as ACDL events (Source 1) — they land in `allEvents[]`, not `networkEvents[]`
4. Tagged `source: 'snowplow-beacon'` (vs. `'snowplow'` for Source 2) so the origin is distinguishable in raw event data

**Duplicates are expected and tolerated:** if a beacon completes normally (no navigation race), both Source 2 and Source 3 may independently capture it, producing two occurrences of the same event — consistent with the existing dual-capture design (Source 1 vs. Source 2 already documents this same tolerance).

`snowplow-parser.js` holds all the shared decode/parse logic (`SP_URL_PATTERN`, `parseSnowplowParams`, `paramSetsFromPostBody`) behind a single `SnowplowParser` namespace object, used by both `panel.js` (Source 2) and `injected.js` (Source 3). It's namespaced deliberately: `injected.js` runs in the inspected page's actual MAIN world, so leaving several generically-named globals there (rather than one) would risk colliding with the page's own code.

---

## State in `panel.js`

| Variable | Source | Cleared by |
|---|---|---|
| `allEvents[]` | Background — ACDL (Source 1) + sendBeacon interception (Source 3) | `EVENTS_CLEARED` port msg, Clear button, `GET_EVENTS` response overwrites |
| `networkEvents[]` | Snowplow network capture (Source 2) | `EVENTS_CLEARED` port msg, Clear button |

`buildEventMap()` merges both arrays into a `Map<eventName, occurrence[]>` that drives all rendering.

`hasAnyEvents()` — helper used in empty-state checks throughout render functions.

---

## Event Payload Shape

```js
{
  event: 'product-page-view',   // matches acdlEvent in shared.js
  eventInfo: {                  // context objects keyed by camelCase name
    pageContext: { pageType: 'product', ... },
    storefrontInstanceContext: { environmentId: '...', storeUrl: '...', ... },
    productContext: { productId: 123, name: '...', sku: '...', pricing: { ... } }
  },
  timestamp: 1714000000000,
  url: 'https://store.example.com/product.html',
  source: 'snowplow'            // 'snowplow' (Source 2, network capture) or 'snowplow-beacon'
                                 // (Source 3, sendBeacon interception); absent for ACDL events
}
```

---

## Event Registry (`shared.js`)

`EVENT_GROUPS` defines the three display groups and their required contexts:

| Event label | `acdlEvent` key | Required contexts |
|---|---|---|
| Page View | `page-view` | pageContext, storefrontInstanceContext |
| Product View | `product-page-view` | + productContext |
| Add to Cart | `add-to-cart` | + shoppingCartContext, changedProductsContext |
| Place Order | `place-order` | + shoppingCartContext, orderContext |
| Initiate Checkout | `initiate-checkout` | pageContext, storefrontInstanceContext, shoppingCartContext |
| Unit Render | `recs-unit-impression-render` | pageContext, storefrontInstanceContext, recommendationsContext |
| Unit View | `recs-unit-view` | same |
| Item Click | `recs-item-click` | same |
| Add to Cart Click | `recs-item-add-to-cart-click` | same |
| Recs API Request Sent | `recs-api-request-sent` | pageContext, storefrontInstanceContext |
| Recs API Response Received | `recs-api-response-received` | pageContext, storefrontInstanceContext, recommendationsContext |
| API Request Sent | `api-request-sent` | pageContext, storefrontInstanceContext, searchInput |
| API Response Received | `api-response-received` | pageContext, storefrontInstanceContext, searchResults |
| Results View | `results-view` | pageContext, storefrontInstanceContext, searchResults |
| Product Click | `product-click` | pageContext, storefrontInstanceContext, searchResults, searchResultProduct |
| Category Page | `category-page` | pageContext, storefrontInstanceContext, searchResults |
| Page Ping | `page-ping` | pageContext, storefrontInstanceContext |
| Link Click | `link_click` | pageContext, storefrontInstanceContext |

The **Live Search Events** group (last four rows above) covers the Adobe Commerce Live Search extension. In practice these only arrive via the Snowplow network capture path (Live Search doesn't push through `window.adobeDataLayer`), but the UI treats them like any other event group — no distinct badge or label.

`product-click` is a Snowplow structured event (`se_ca: "search"`, `se_ac: "product-click"`, `se_la` = clicked SKU) rather than an unstructured `ue_px` event — `parseSnowplowParams` falls through to its `act || cat` fallback to derive the event name.

`CONTEXT_VALIDATORS` maps each context key to required fields and optional `check()` functions:
- `productContext` — requires `pricing.regularPrice` and `pricing.currencyCode`
- `shoppingCartContext` — requires non-empty `items[]`
- `changedProductsContext` — validates each `items[i].product` and `items[i].quantity`
- `recommendationsContext` — validates each `units[i]` for `unitId`, `unitName`, `typeId`, non-empty `products[]`; `unitId` must also match a unit received in a `recs-api-response-received` event (set built by `collectApiUnitIds`; if none captured yet the check is skipped and a "not verified" warning is shown instead), and each `products[j].unitId` must equal its unit's `unitId`
- `searchInput` — requires `searchUnitId`, `searchRequestId`, `page`, `perPage`, non-empty `queryTypes[]`. `query` is deliberately not required — PLP category listing requests fetch all products in a category with an empty query, which is valid.
- `searchResults` — requires `searchUnitId`, `searchRequestId`, `page`, `perPage`, `productCount`, `categoryCount`, `suggestionCount`; checks `products`/`categories`/`suggestions`/`facets` are arrays (empty allowed — zero results is valid)
- `searchResultProduct` — requires `name`, `sku`, `url`, `price`, `rank`

### Data-store contract (`contractFindings` in `shared.js`)

Applied only when `options.snowplow` is set (`validateOccurrence()` derives it from `occ.source`; ACDL events have a different payload shape). `validateEvent()` returns `willBeRejected` and per-context `rejected` flags; rejected issues are prefixed "Rejected by the data store — " and use the data-store wording (`$.placement: is missing but it is required`). Only properties whose absence or wrong type makes enrichment reject the whole event are flagged as rejections; everything else is a "Check —" finding. Keep the rules in sync with `event-data-contract.md` of the snowplow-event-investigation skill (the MCP's `contracts.py`).

### Recommendations mode (`analyzeRecsMode` in `shared.js`, `captureRecsCall` in `panel.js`)

`panel.js` records POSTs to `/precs/recommendations` (mode `custom`) and `/precs/preconfigured` (mode `preconfigured`) from `chrome.devtools.network` (HAR seed + `onRequestFinished`), parses the request and response units (`parseRecsUnits`) and groups them into page loads (`entry.pageref`, fallback navigation counter). `analyzeRecsMode()` is pure and returns the per-unit table and the warn/ok/info flags rendered in `#modePanel`. Not captured by `injected.js`, so it needs DevTools open (or the request still in the Network panel when it opens).

### Pipeline checks (`analyzeCollector`, `analyzeDashboardReadiness` in `shared.js`; `renderPipeline` in `panel.js`)

`captureCollectorRequest()` records every Snowplow collector request with `entry.response.status` (0 = blocked/failed), grouped into page loads like the Recommendations calls. `DASHBOARD_COLUMNS` mirrors the required-events table of the Adobe storefront events documentation; `DASHBOARD_EVENT_KEYS` maps the documentation event names to this extension's event keys. An event is `datalayer-only` when it was captured from ACDL (no `source`) but no Snowplow beacon of the same event was seen. Both panels sit in `#bottomPanels` next to the Recommendations mode panel.

### UI conventions (panel)

- No inline scripts; styles in `ui.css` / `panel.css` (the only inline styles are one-off margins and the meter width).
- Status is icon + text everywhere (`STATUS`, `EVENT_STATE` in `panel.js`), never colour only. States: `ok`, `issues`, `rejected`, `missing`; event chips add `warn` and `datalayer-only`.
- Rendering is rAF-batched (`render()` → `renderNow()`); only the active tab is rebuilt. The Dashboard tab (internal id `pipeline`) keeps a persistent shell (`pipelineShell`) so the Commerce Admin unit id textarea keeps focus. Context cards (`<details>`) remember user toggles in `ui.open`.
- Recommendation types: `REC_TYPES` in `shared.js` mirrors the Adobe documentation table (source URL in a comment). `recTypeForSignal()` maps ranker signals (`rankerBlended[].signal`) to a type; only `most_viewed`, `viewed_viewed` (plus `recently_viewed`, `more_like_this`, which are not documentation types) were observed on real storefronts, the rest are matched by name. `analyzeRecTypes()` derives the per-type status from the captured events.
- `tabs` permission is intentionally not requested.

---

## Background Service Worker (`background.js`)

- Storage: `chrome.storage.session`, key `tab_events_<tabId>`
- One DevTools port per tab stored in `devtoolsPorts` Map
- Events accumulate across page navigations and persist until the user clicks Clear or the tab is closed
- Badge text = count of unique event names seen on the tab

**Message types:**

| Type | Direction | Purpose |
|---|---|---|
| `EVENT_CAPTURED` | content.js → background | Store ACDL or sendBeacon-intercepted event, forward to panel |
| `GET_EVENTS` | panel → background | Load stored events on panel init |
| `CLEAR_EVENTS` | panel → background | Clear storage + badge |
| `EVENTS_CLEARED` | background → panel (port) | Panel resets both arrays |
| `EVENT_CAPTURED` | background → panel (port) | Panel appends to `allEvents` |
| `INIT` | panel → background (port) | Register panel port for tab |

---

## How to Load the Extension

1. Open Chrome → `chrome://extensions`
2. Enable **Developer mode**
3. Click **Load unpacked** → select `chrome-extension/` directory
4. Open DevTools on any page → **Commerce Events** tab appears
5. After editing any file: click the reload icon on the extension card, then close/reopen DevTools

The extension requires no build step — all files are plain JS loaded directly.

---

## Key Design Decisions

- **No build toolchain** — plain JS/HTML/CSS only, zero dependencies, load-unpacked development
- **MAIN-world injection** — required to access `window.adobeDataLayer` before page scripts run
- **Triple capture** — ACDL, Snowplow network capture, and sendBeacon interception run independently; same event may appear from more than one source if multiple channels catch it
- **Separate `networkEvents` array** — avoids a race condition: the `GET_EVENTS` response from background overwrites `allEvents` on init; Snowplow events stored separately survive this
- **No webRequest permission** — network capture uses `chrome.devtools.network` which is permission-free and provides full POST bodies; `webRequest` cannot read POST bodies in MV3. The sendBeacon interception (Source 3) reads the body directly from the page's own call arguments, so it needed no new permissions either.
- **Session storage** — ACDL events persist across panel close/reopen and page navigations within the same browser session; cleared only on explicit Clear or tab close

---

## Release Process

### 1. Bump the version

Update `manifest.json` → `"version"` field (e.g. `"1.0.2"`).

### 2. Package

```bash
bash package.sh
```

This creates `commerce-events-debugger-v<version>.zip` in the project root.

### 3. GitHub release

Create a new GitHub release tagged `v<version>` and attach the ZIP as a release asset.

### 4. Update the Confluence wiki page

**Page ID:** `3865561181` (namespace: `ceng`)
**Tool:** `mcp__wiki__update_confluence_article`

Steps:
1. Fetch the current page first with `mcp__wiki__get_confluence_page` (page ID `3865561181`) to confirm the current version number and content.
2. Write a `.wiki` file (e.g. `/tmp/wiki-update.wiki`) containing the full updated page body in **Atlassian Confluence wiki markup** — not HTML/storage format. Key syntax:
   - Headings: `h2.`, `h3.`
   - Bold: `*text*`, inline code: `{{text}}`
   - Links: `[label|url]`
   - Tables: `||header||` rows, `|cell|` rows
   - Macros: `{info}...{info}`, `{panel:title=...|borderColor=...}...{panel}`, `{expand:title=...}...{expand}`
   - Emoticons: `(/)` = tick, `(x)` = cross, `\\` = line break inside a list item
3. In the wiki file, make two updates:
   - **Install section (Step 1):** update the ZIP filename and folder name to the new version.
   - **Release history table:** prepend a new row for the new version with the date (`YYYY-MM-DD`) and a plain-English summary of what changed.
4. Call `mcp__wiki__update_confluence_article` with `page_id=3865561181` and the absolute path to the `.wiki` file.

---

## Snowplow Payload Decoding Reference

```
ue_px  → base64url → JSON → { schema: "iglu:...unstruct_event...", data: { schema: "iglu:vendor/event-name/...", data: {...} } }
                                                                           ^^^^^^^^^^^^ event name is path segment [1]

cx     → base64url → JSON → { schema: "iglu:...contexts...", data: [ { schema: "iglu:vendor/context-name/...", data: {...} } ] }
                                                                              ^^^^^^^^^^^^ camelCase this to get eventInfo key
```

`b64Decode` replaces `-`→`+` and `_`→`/` before `atob()` to handle URL-safe base64.
`schemaNameToKey` splits on `/`, takes index `[1]`, converts kebab-case to camelCase.
