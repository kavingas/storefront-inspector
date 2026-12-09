# Commerce Events Debugger

A Google Chrome DevTools extension for inspecting and validating Adobe Commerce storefront events (MSE SDK) and Product Recommendations events in real time. It shows which events a storefront publishes, what is wrong with them, and which dashboard statistics and recommendation types depend on them.

![The Captured events tab with a Unit Render event that the data store would reject because placement is missing](docs/img/events-rejected.png)

## What it does

- **Captures** storefront events from the data layer, the Snowplow collector requests and `navigator.sendBeacon` calls.
- **Validates** the contexts attached to each event and flags events the data store would reject, with the exact message.
- **Explains** what is missing: which dashboard columns need an event, which recommendation types are generated from it, and how to publish it.
- **Checks the delivery** of events (collector requests and HTTP status) and the unit IDs used by recommendation units.

The panel has three tabs:

| Tab | What it shows |
|---|---|
| **Captured events** | Every storefront event captured on the tab, with context validation. |
| **Dashboard** | The events required to populate the Product Recommendations dashboard statistics, whether they reach the collector, and which unit IDs the units use. |
| **Recommendation types** | The events used to generate each type of recommendation (Most Viewed, Trending, ...), and which type each unit on the page uses. |

**Captured event groups:**

| Group | Events |
|---|---|
| Catalog & Purchase Events | Page View, Product View, Add to Cart, Place Order, Initiate Checkout |
| Recommendations Tracking Events | API Request Sent, API Response Received, Unit Render, Unit View, Item Click, Add to Cart Click |
| Live Search Events | API Request Sent, API Response Received, Results View, Product Click, Category Page |
| Snowplow Tracker Events | Page Ping, Link Click |

## Quick start

1. Open the storefront page and open DevTools (`F12`, or `Cmd + Option + I` on Mac).
2. Select the **Commerce Events** tab.
3. **Accept the cookie banner** and disable ad blockers. With Cookie Restriction Mode enabled, nothing is collected before consent.
4. **Reload the page** with DevTools open, so the panel sees the requests, then browse: view a product, click a recommendation, add to cart.
5. Use **Copy report** in the header to copy a Markdown summary for a support case.

## Screenshots

The screenshots use demo data from a fictional store.

### Captured events

Select an event to see its contexts. Events the data store would reject are marked with a red icon and quote the data-store message. Use the filter (All / Problems / Not seen) to find them.

![Captured events: Unit Render rejected by the data store](docs/img/events-rejected.png)

For events that were not seen, the panel lists what the event needs, which dashboard columns depend on it and the publish snippet from the Adobe examples.

![Captured events: guide for an event that was not seen](docs/img/events-not-seen.png)

### Dashboard

The events required for each dashboard column, whether they reach the collector, and the mode and unit IDs of each recommendation unit.

![Dashboard tab with the required events per column, collector requests and recommendations mode](docs/img/dashboard.png)

### Recommendation types

The events used to generate each recommendation type, based on the [Recommendation type](https://developer.adobe.com/commerce/services/shared-services/storefront-events/#recommendation-type) table of the Adobe documentation, and the type each unit on the page uses (from its ranker signal).

![Recommendation types tab](docs/img/recommendation-types.png)

### Dark theme and popup

The panel follows the DevTools theme. The toolbar popup is a short guide to opening the panel.

![Captured events in the dark theme](docs/img/events-dark.png)

![Toolbar popup](docs/img/popup.png)

## How it works

### Capture sources

Events reach the panel from three independent sources. The same event can arrive from more than one, which is expected.

![Three capture sources feed one panel](docs/img/capture-sources.png)

**Source 1 — Adobe Client Data Layer (ACDL).** `injected.js` runs in the `MAIN` world at `document_start` and patches `window.adobeDataLayer.push` before any page script runs. Intercepted events travel through:

```
injected.js (MAIN world)
  → window.postMessage
  → content.js (isolated world)
  → chrome.runtime.sendMessage
  → background.js (service worker, stores per-tab)
  → panel port → panel.js
```

**Source 2 — Snowplow network beacons.** `panel.js` monitors the DevTools Network panel for HTTP beacons sent by the MSE Snowplow plugin. Existing HAR entries (on DevTools open) and new requests (via `onRequestFinished`) are captured and decoded:

- `ue_px` field (base64url) → event name extracted from schema URI
- `cx` field (base64url) → context entities mapped to `eventInfo` keys

No extra manifest permissions are required: `chrome.devtools.network` is available in all DevTools contexts. The same listener records the HTTP status of every collector request and the calls to `/precs/recommendations` and `/precs/preconfigured`.

**Source 3 — `navigator.sendBeacon` interception.** Some events (for example Live Search `product-click`) are sent right before the page navigates away, which can tear down the Network capture before it reports the request. `injected.js` reads the beacon body at the moment the page calls `sendBeacon`, so these events are not lost.

### Where an event can go wrong

The collector answers `200 ok` even for events that enrichment later moves to the bad bucket. The extension sees the first three steps; the data store decides the rest.

![Where an event can go wrong before it reaches a dashboard](docs/img/event-journey.png)

### Validation

Each event is validated against its required contexts (`pageContext`, `storefrontInstanceContext`, `productContext`, etc.). Missing fields and structural issues are highlighted per context in the panel.

### Data-store contract check

For events captured from Snowplow beacons, the extension replicates the schema rules that make enrichment reject an event, and marks a failing event with a red icon and a **"will be rejected by the data store"** banner that quotes the message, for example `$.placement: is missing but it is required (recommendation-unit 1-0-4)`.

Checked: `recommendation-unit` (`name`, `unitId`, `itemsCount`, `backupsCount`, `configType`, `source`, `recType`, `placement`), `recommended-item` (ranks, `name`, `sku`, `url`, `currencyCode`, `prices`) and `storefront-instance` (all required properties and integer types). Findings that are only suspicious (for example a null `imageUrl`, or `itemsCount` not matching the items sent) are shown as "Check".

The check predicts rejection from the schema rules. It cannot confirm that the data store accepted an event.

### Recommendations mode

Dashboard statistics are matched by `unitId`. Units loaded with `/precs/preconfigured` keep the ID of the unit created in Commerce Admin. Units requested with `/precs/recommendations` (custom mode, for example an AEM component with a fixed recommendation type) get an ID generated on the page, usually new on every load.

![Custom units get a new ID on every load; preconfigured units keep theirs](docs/img/custom-vs-preconfigured.png)

The Dashboard tab lists every call with the units, their `unitId`s and the number of page loads seen, and flags:

- calls in custom mode;
- the same unit name with several `unitId`s (ID regenerated per page load);
- events that say `configType: preconfigured` but whose ID comes from a custom call;
- unit IDs that are not in the optional list of Commerce Admin unit IDs pasted into the box (kept in the panel's local storage).

### Dashboard checks

Automates the manual steps of [Verify event collection](https://developer.adobe.com/commerce/services/shared-services/storefront-events/collector/verify) in the Adobe documentation.

- **Collector requests (tp2):** every request to the Snowplow collector with its HTTP status, per page load. It warns when events fired in the data layer but no `tp2` request followed (cookie consent, ad blocker, Cookie Restriction Mode), when a request has no status (blocked by an ad blocker, CSP or network) and when a request returns 4xx/5xx.
- **Events required for each dashboard column:** one row per Product Recommendations dashboard column (Impressions, Views, Clicks, Revenue, LT Revenue, CTR, vCTR) with its required events, from the [Required dashboard events](https://developer.adobe.com/commerce/services/shared-services/storefront-events/#required-dashboard-events-1) table. Each event is *sent* (beacon seen and valid), *sent (check)*, *rejected by data store*, *data layer only* (fired but no beacon seen) or *missing*. A column is READY only when all its events are sent. This rates the captured input, not the dashboard calculation.

### Recommendation types

The Recommendation types tab maps each unit's ranker signal (`rankerBlended[].signal`) to a type in the documentation table and shows whether the events the type depends on were captured. Signals `most_viewed` and `viewed_viewed` were observed on real storefronts; other signal names are matched by name.

### Accessibility

Status is always shown with an icon and text (never colour alone), tabs and the event list support arrow keys, controls have visible focus, and animations respect `prefers-reduced-motion`.

## Installation

No build step is required. All files are plain JS/HTML/CSS.

1. Open Chrome and go to `chrome://extensions`
2. Enable **Developer mode** (toggle in the top-right)
3. Click **Load unpacked** and select this directory
4. Open DevTools on any Adobe Commerce storefront page
5. Select the **Commerce Events** tab

After editing any file, click the reload icon on the extension card in `chrome://extensions`, then close and reopen DevTools.

## File map

```
├── manifest.json     MV3 manifest — scripts, permissions, devtools page
├── devtools.html     Entry point registered as devtools_page
├── devtools.js       Registers the "Commerce Events" tab in DevTools
├── panel.html        DevTools panel markup (tabs: Captured events, Dashboard, Recommendation types)
├── panel.css         DevTools panel layout
├── panel.js          Event capture and panel rendering
├── ui.css            Design tokens (light/dark) and shared components
├── theme.js          Sets the light/dark theme from DevTools or the OS
├── shared.js         Event registry, validators, contract check, dashboard, mode and recommendation-type analysis
├── snowplow-parser.js Snowplow beacon decoding shared by the panel and injected.js
├── injected.js       MAIN-world script — patches window.adobeDataLayer and navigator.sendBeacon
├── content.js        Isolated-world bridge — postMessage → chrome.runtime
├── background.js     Service worker — stores events per tab, routes to panel
├── popup.html        Toolbar popup (how to open the panel)
├── popup.css         Popup layout
├── popup.js          Popup version badge
└── docs/img/         Screenshots (demo data) and diagrams used in this README
```

## Permissions

| Permission | Purpose |
|---|---|
| `storage` | Persists events in `chrome.storage.session` keyed by tab |

`host_permissions` only covers `https://api.github.com/*` (release check). The `tabs` permission is not needed: the tab id comes from `chrome.devtools.inspectedWindow` and the content script sender.

## Context validators

| Context | Required fields |
|---|---|
| `pageContext` | `pageType` |
| `storefrontInstanceContext` | `environmentId`, `environment`, `storeUrl`, `baseCurrencyCode`, `storeViewCurrencyCode`, store, store view and website codes, ids and names, `storefrontTemplate` |
| `productContext` | `name`, `sku`, `topLevelSku`, `productType`, `canonicalUrl`, `mainImageUrl`, non-empty `categories` |
| `shoppingCartContext` | `id` (or `cartId`), `totalQuantity` (or `itemsCount`), non-empty `items[]` |
| `orderContext` | `orderId` |
| `changedProductsContext` | non-empty `items[]` with `product` and `quantity` per item |
| `recommendationsContext` | non-empty `units[]` with `unitId`, `unitName` (or `name`), `typeId` (or `recType`), and products per unit |

## Notes

- Events persist across page navigations within the same browser session and survive panel close/reopen. They are cleared only when the user clicks **Clear** or closes the tab.
- The same event may appear from several sources if more than one channel is active; this is expected and intentional.
- ACDL events are stored in `allEvents[]`; Snowplow events in a separate `networkEvents[]` to avoid a race condition with the `GET_EVENTS` init response overwriting `allEvents`.
- The extension checks what the browser sends. Confirming that the data store accepted an event requires a check on the data store side.
- To regenerate the screenshots, load the panel with mocked `chrome.*` APIs and demo data; do not use real customer data in `docs/img`.
