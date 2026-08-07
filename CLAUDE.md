# Commerce Events Debugger — CLAUDE.md

## Project Purpose

A Google Chrome DevTools extension that intercepts and validates Adobe Commerce storefront events (MSE SDK) and Product Recommendation events in real time. It captures events from two independent sources and validates context data integrity against required fields.

---

## Chrome Extension — File Map

```
chrome-extension/
├── manifest.json     MV3 manifest — declares scripts, permissions, devtools page
├── devtools.html     Entry point registered as devtools_page; loads devtools.js
├── devtools.js       Registers the "Commerce Events" tab in DevTools
├── panel.html        The DevTools panel UI — loads shared.js then panel.js
├── panel.js          All panel logic: event capture, validation, rendering
├── shared.js         Event registry (EVENT_GROUPS, ALL_EVENTS) + validators
├── injected.js       Runs in MAIN world — patches window.adobeDataLayer
├── content.js        Isolated world bridge — postMessage → chrome.runtime
├── background.js     Service worker — stores events per tab, routes to panel
└── popup.js          Popup view (polls background every 1 s; separate from panel)
```

---

## Event Capture — Two Independent Sources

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
3. `SP_URL_PATTERN` regex matches both GET (`/i?tv=`) and POST (`/tp2`) Snowplow endpoints
4. For GET requests: params read from URL search params
5. For POST requests: body parsed as `payload_data` JSON (`{ schema: "iglu:.../payload_data/...", data: [...] }`)
6. `ue_px` field (base64url) → decoded → parsed as self-describing event → event name extracted from schema URI path segment
7. `cx` field (base64url) → decoded → parsed as contexts array → each entity mapped to `eventInfo` by converting kebab-case schema name to camelCase key (e.g. `product-context` → `productContext`)
8. Results pushed into `networkEvents[]` array (kept separate from `allEvents[]` to avoid overwrite race condition with `GET_EVENTS` response)

**No extra permissions are needed.** `chrome.devtools.network` is available in all DevTools page contexts without a manifest permission.

---

## State in `panel.js`

| Variable | Source | Cleared by |
|---|---|---|
| `allEvents[]` | Background (ACDL path) | `EVENTS_CLEARED` port msg, Clear button, `GET_EVENTS` response overwrites |
| `networkEvents[]` | Snowplow network capture | `EVENTS_CLEARED` port msg, Clear button |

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
  source: 'snowplow'            // present only on network-captured events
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
| Unit Render | `recs-unit-impression-render` | pageContext, storefrontInstanceContext, recommendationsContext |
| Unit View | `recs-unit-view` | same |
| Item Click | `recs-item-click` | same |
| Add to Cart Click | `recs-item-add-to-cart-click` | same |
| API Request Sent | `api-request-sent` | pageContext, storefrontInstanceContext, searchInput |
| API Response Received | `api-response-received` | pageContext, storefrontInstanceContext, searchResults |
| Results View | `results-view` | pageContext, storefrontInstanceContext, searchResults |
| Product Click | `product-click` | pageContext, storefrontInstanceContext, searchResults, searchResultProduct |

The **Live Search Events** group (last four rows above) covers the Adobe Commerce Live Search extension. In practice these only arrive via the Snowplow network capture path (Live Search doesn't push through `window.adobeDataLayer`), but the UI treats them like any other event group — no distinct badge or label.

`product-click` is a Snowplow structured event (`se_ca: "search"`, `se_ac: "product-click"`, `se_la` = clicked SKU) rather than an unstructured `ue_px` event — `parseSnowplowParams` falls through to its `act || cat` fallback to derive the event name.

`CONTEXT_VALIDATORS` maps each context key to required fields and optional `check()` functions:
- `productContext` — requires `pricing.regularPrice` and `pricing.currencyCode`
- `shoppingCartContext` — requires non-empty `items[]`
- `changedProductsContext` — validates each `items[i].product` and `items[i].quantity`
- `recommendationsContext` — validates each `units[i]` for `unitId`, `unitName`, `typeId`, non-empty `products[]`
- `searchInput` — requires `searchUnitId`, `searchRequestId`, `query`, `page`, `perPage`, non-empty `queryTypes[]`
- `searchResults` — requires `searchUnitId`, `searchRequestId`, `page`, `perPage`, `productCount`, `categoryCount`, `suggestionCount`; checks `products`/`categories`/`suggestions`/`facets` are arrays (empty allowed — zero results is valid)
- `searchResultProduct` — requires `name`, `sku`, `url`, `price`, `rank`

---

## Background Service Worker (`background.js`)

- Storage: `chrome.storage.session`, key `tab_events_<tabId>`
- One DevTools port per tab stored in `devtoolsPorts` Map
- Events accumulate across page navigations and persist until the user clicks Clear or the tab is closed
- Badge text = count of unique event names seen on the tab

**Message types:**

| Type | Direction | Purpose |
|---|---|---|
| `EVENT_CAPTURED` | content.js → background | Store ACDL event, forward to panel |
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
- **Dual capture** — ACDL and Snowplow network capture run independently; same event may appear from both if both channels are active
- **Separate `networkEvents` array** — avoids a race condition: the `GET_EVENTS` response from background overwrites `allEvents` on init; Snowplow events stored separately survive this
- **No webRequest permission** — network capture uses `chrome.devtools.network` which is permission-free and provides full POST bodies; `webRequest` cannot read POST bodies in MV3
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
