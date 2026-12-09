# Commerce Events Debugger

A Google Chrome DevTools extension for inspecting and validating Adobe Commerce storefront events (MSE SDK) and Product Recommendations events in real time.

## What it does

The extension captures events from two independent sources and validates the context data attached to each event against required fields, surfacing missing or malformed data directly in DevTools.

**Captured event groups:**

| Group | Events |
|---|---|
| Adobe Commerce Events | Page View, Product View, Add to Cart, Place Order, Initiate Checkout |
| Recommendations Events | Unit Render, Unit View, Item Click, Add to Cart Click, API Request Sent, API Response Received |
| Live Search Events | API Request Sent, API Response Received, Results View, Product Click, Category Page |
| Snowplow Tracker Events | Page Ping, Link Click |

## How it works

### Source 1 — Adobe Client Data Layer (ACDL)

`injected.js` runs in the `MAIN` world at `document_start` and patches `window.adobeDataLayer.push` before any page script runs. Intercepted events travel through:

```
injected.js (MAIN world)
  → window.postMessage
  → content.js (isolated world)
  → chrome.runtime.sendMessage
  → background.js (service worker, stores per-tab)
  → panel port → panel.js
```

### Source 2 — Snowplow Network Beacons

`panel.js` monitors the DevTools Network panel for HTTP beacons sent by the MSE Snowplow plugin. Both existing HAR entries (on DevTools open) and new requests (via `onRequestFinished`) are captured and decoded:

- `ue_px` field (base64url) → event name extracted from schema URI
- `cx` field (base64url) → context entities mapped to `eventInfo` keys

No extra manifest permissions are required — `chrome.devtools.network` is available in all DevTools contexts.

### Validation

Each event is validated against its required contexts (`pageContext`, `storefrontInstanceContext`, `productContext`, etc.). Missing fields and structural issues are highlighted inline in the panel.

### Interface

The panel has three tabs and follows the DevTools light or dark theme:

- **Captured events** — filterable event list (All / Problems / Not seen) with arrow-key navigation, context validation per event, and for events not seen a guide with the required contexts, the dashboard columns that need the event and the publish snippet from the Adobe examples.
- **Dashboard** — the events required to populate the dashboard statistics: the [Required dashboard events](https://developer.adobe.com/commerce/services/shared-services/storefront-events/#required-dashboard-events-1) table of the Adobe documentation per column (Impressions, Views, Clicks, Revenue, LT Revenue, CTR, vCTR) with the state of each event, plus collector requests and Recommendations mode (below).
- **Recommendation types** — the events used to generate recommendations: the [Recommendation type](https://developer.adobe.com/commerce/services/shared-services/storefront-events/#recommendation-type) table of the Adobe documentation (Most Viewed, Most Purchased, Most added to cart, Viewed this viewed that, Viewed this bought that, Bought this bought that, Trending, Conversion: View to purchase, Conversion: View to cart) with the events each type needs, their state in this tab and the pages the documentation lists. It also lists the units requested on the page, the ranker signal of each (`rankerBlended`) and the recommendation type it maps to.
- **Copy report** in the header copies a Markdown report (storefront details, event states, collector requests, mode, dashboard readiness, recommendation types) for a support case.

Accessibility: status is always shown with an icon and text (never colour alone), tabs and the event list support arrow keys, controls have visible focus, and animations respect `prefers-reduced-motion`.

### Data-store contract check

The Snowplow collector answers `200 ok` even for events that enrichment later moves to the bad bucket, so such events never reach the Product Recommendations dashboards. For events captured from Snowplow beacons the extension replicates those schema rules and marks a failing event with a red dot and a **"will be rejected by the data store"** banner that quotes the data-store message, for example `$.placement: is missing but it is required (recommendation-unit 1-0-4)`.

Checked: `recommendation-unit` (`name`, `unitId`, `itemsCount`, `backupsCount`, `configType`, `source`, `recType`, `placement`), `recommended-item` (ranks, `name`, `sku`, `url`, `currencyCode`, `prices`) and `storefront-instance` (all required properties and integer types). Findings that are only suspicious (for example a null `imageUrl`, `itemsCount` not matching the items sent) are shown as "Check".

### Recommendations mode check

The **Recommendations Mode** bar lists every call to `/precs/recommendations` (custom mode) and `/precs/preconfigured`, with the units, their `unitId`s and the number of page loads seen. It flags:

- calls in custom mode: the unit id is generated on the page, so Commerce Admin cannot show statistics for the unit;
- the same unit name with several `unitId`s (id regenerated per page load);
- events that say `configType: preconfigured` but whose id comes from a custom call;
- unit ids that are not in the optional list of Commerce Admin unit ids pasted into the box (kept in the panel's local storage).

### Dashboard tab checks

Automates the manual steps of [Verify event collection](https://developer.adobe.com/commerce/services/shared-services/storefront-events/collector/verify) in the Adobe documentation. The bottom bar shows:

- **Collector requests (tp2):** every request to the Snowplow collector with its HTTP status, per page load. It warns when events fired in the data layer but no `tp2` request followed (cookie consent, ad blocker, Cookie Restriction Mode), when a request has no status (blocked by an ad blocker, CSP or network) and when a request returns 4xx/5xx. The collector answers 200 even for events that enrichment later rejects, so a green line here does not prove the data store accepted them.
- **Events required for each dashboard column:** one row per Product Recommendations dashboard column (Impressions, Views, Clicks, Revenue, LT Revenue, CTR, vCTR) with its required events, using the table in the documentation. Each event chip is *sent* (collector beacon seen and valid), *sent (check)*, *rejected by data store* (contract check), *data layer only* (fired but no beacon seen) or *missing*. A column is READY only when all its events are sent. This rates the captured input, not the dashboard calculation.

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
├── shared.js         Event registry, validators, pipeline, mode and recommendation-type analysis
├── injected.js       MAIN-world script — patches window.adobeDataLayer
├── content.js        Isolated-world bridge — postMessage → chrome.runtime
├── background.js     Service worker — stores events per tab, routes to panel
├── popup.html        Toolbar popup (how to open the panel)
├── popup.css         Popup layout
└── popup.js          Popup version badge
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
| `storefrontInstanceContext` | `environmentId`, `environment`, `storeUrl`, `baseCurrencyCode`, `storeViewCurrencyCode` |
| `productContext` | `name`, `sku`, `pricing.regularPrice`, `pricing.currencyCode` |
| `shoppingCartContext` | `id` (or `cartId`), `totalQuantity` (or `itemsCount`), non-empty `items[]` |
| `orderContext` | `orderId` |
| `changedProductsContext` | non-empty `items[]` with `product` and `quantity` per item |
| `recommendationsContext` | non-empty `units[]` with `unitId`, `unitName`, `typeId`, and products per unit |

## Notes

- Events persist across page navigations within the same browser session and survive panel close/reopen. They are cleared only when the user clicks **Clear** or closes the tab.
- The same event may appear from both ACDL and Snowplow sources if both channels are active — this is expected and intentional.
- ACDL events are stored in `allEvents[]`; Snowplow events in a separate `networkEvents[]` to avoid a race condition with the `GET_EVENTS` init response overwriting `allEvents`.
