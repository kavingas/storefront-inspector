'use strict';

const EVENT_GROUPS = [
    {
        group: 'Catalog & Purchase Events',
        events: [
            {
                id: 'page-view',
                label: 'Page View',
                acdlEvent: 'page-view',
                contexts: ['pageContext', 'storefrontInstanceContext']
            },
            {
                id: 'product-view',
                label: 'Product View',
                acdlEvent: 'product-page-view',
                contexts: ['pageContext', 'storefrontInstanceContext', 'productContext']
            },
            {
                id: 'add-to-cart',
                label: 'Add to Cart',
                acdlEvent: 'add-to-cart',
                contexts: ['pageContext', 'storefrontInstanceContext', 'productContext', 'shoppingCartContext']
            },
            {
                id: 'place-order',
                label: 'Place Order',
                acdlEvent: 'place-order',
                contexts: ['pageContext', 'storefrontInstanceContext', 'shoppingCartContext', 'orderContext']
            },
            {
                id: 'initiate-checkout',
                label: 'Initiate Checkout',
                acdlEvent: 'initiate-checkout',
                contexts: ['pageContext', 'storefrontInstanceContext', 'shoppingCartContext']
            }
        ]
    },
    {
        group: 'Recommendations Tracking Events',
        events: [
            {
                id: 'recs-unit-render',
                label: 'Unit Render',
                acdlEvent: 'recs-unit-impression-render',
                contexts: ['pageContext', 'storefrontInstanceContext', 'recommendationsContext']
            },
            {
                id: 'recs-unit-view',
                label: 'Unit View',
                acdlEvent: 'recs-unit-view',
                contexts: ['pageContext', 'storefrontInstanceContext', 'recommendationsContext']
            },
            {
                id: 'recs-item-click',
                label: 'Item Click',
                acdlEvent: 'recs-item-click',
                contexts: ['pageContext', 'storefrontInstanceContext', 'recommendationsContext']
            },
            {
                id: 'recs-add-to-cart-click',
                label: 'Add to Cart Click',
                acdlEvent: 'recs-item-add-to-cart-click',
                contexts: ['pageContext', 'storefrontInstanceContext', 'recommendationsContext']
            },
            {
                id: 'recs-api-request',
                label: 'API Request Sent',
                acdlEvent: 'recs-api-request-sent',
                contexts: ['pageContext', 'storefrontInstanceContext']
            },
            {
                id: 'recs-api-response',
                label: 'API Response Received',
                acdlEvent: 'recs-api-response-received',
                contexts: ['pageContext', 'storefrontInstanceContext', 'recommendationsContext']
            }
        ]
    },
    {
        group: 'Live Search Events',
        events: [
            {
                id: 'live-search-request',
                label: 'API Request Sent',
                acdlEvent: 'api-request-sent',
                contexts: ['pageContext', 'storefrontInstanceContext', 'searchInput']
            },
            {
                id: 'live-search-response',
                label: 'API Response Received',
                acdlEvent: 'api-response-received',
                contexts: ['pageContext', 'storefrontInstanceContext', 'searchResults']
            },
            {
                id: 'live-search-results-view',
                label: 'Results View',
                acdlEvent: 'results-view',
                contexts: ['pageContext', 'storefrontInstanceContext', 'searchResults']
            },
            {
                id: 'live-search-product-click',
                label: 'Product Click',
                acdlEvent: 'product-click',
                contexts: ['pageContext', 'storefrontInstanceContext', 'searchResults', 'searchResultProduct']
            },
            {
                id: 'live-search-category-page',
                label: 'Category Page',
                acdlEvent: 'category-page',
                contexts: ['pageContext', 'storefrontInstanceContext', 'searchResults']
            }
        ]
    },
    {
        group: 'Snowplow Tracker Events',
        events: [
            {
                id: 'page-ping',
                label: 'Page Ping',
                acdlEvent: 'page-ping',
                contexts: ['pageContext', 'storefrontInstanceContext']
            },
            {
                id: 'link-click',
                label: 'Link Click',
                acdlEvent: 'link_click',
                contexts: ['pageContext', 'storefrontInstanceContext']
            }
        ]
    }
];

const ALL_EVENTS = EVENT_GROUPS.flatMap(g => g.events);

const CONTEXT_VALIDATORS = {
    pageContext: {
        label: 'Page',
        requiredFields: ['pageType']
    },
    storefrontInstanceContext: {
        label: 'Storefront',
        requiredFields: [
            'environmentId', 'environment', 'storeUrl',
            'baseCurrencyCode', 'storeViewCurrencyCode',
            'storeCode', 'storeId', 'storeName',
            'storeViewCode', 'storeViewId', 'storeViewName',
            'websiteCode', 'websiteId', 'websiteName',
            'storefrontTemplate'
        ],
        check(ctx, errors) {
            const valid = ['Production', 'Testing'];
            if (ctx.environment !== undefined && !valid.includes(ctx.environment)) {
                errors.push(`environment "${ctx.environment}" is invalid — must be "Production" or "Testing"`);
            }
        }
    },
    productContext: {
        label: 'Product',
        requiredFields: ['name', 'sku', 'topLevelSku', 'productType', 'canonicalUrl', 'mainImageUrl'],
        nonEmptyArrays: ['categories'],
        check(ctx, issues) {
            // pricing is present in ACDL events but absent from the Snowplow product schema
            if (ctx.pricing) {
                if (ctx.pricing.regularPrice == null) issues.push('pricing.regularPrice is missing');
                // if (!ctx.pricing.currencyCode) issues.push('pricing.currencyCode is missing or null');
            }
        }
    },
    shoppingCartContext: {
        label: 'Shopping Cart',
        requiredFields: ['subtotalExcludingTax', 'subtotalIncludingTax'],
        nonEmptyArrays: ['items'],
        check(ctx, issues) {
            // ACDL uses 'id'/'totalQuantity'; Snowplow schema uses 'cartId'/'itemsCount'
            if (ctx.id == null && ctx.cartId == null) issues.push('id (or cartId) is missing');
            if (ctx.totalQuantity == null && ctx.itemsCount == null) issues.push('totalQuantity (or itemsCount) is missing');
            if (Array.isArray(ctx.items)) {
                ctx.items.forEach((item, i) => {
                    for (const f of ['basePrice', 'cartItemId', 'offerPrice', 'productName', 'productSku', 'qty']) {
                        if (item[f] == null) issues.push(`items[${i}].${f} is missing`);
                    }
                    if (item.qty != null && !Number.isInteger(item.qty)) issues.push(`items[${i}].qty must be an integer`);
                });
            }
        }
    },
    orderContext: {
        label: 'Order',
        requiredFields: ['orderId']
    },
    changedProductsContext: {
        label: 'Changed Products',
        nonEmptyArrays: ['items'],
        check(ctx, issues) {
            if (Array.isArray(ctx.items)) {
                ctx.items.forEach((item, i) => {
                    if (!item.product) issues.push(`items[${i}].product is missing`);
                    if (item.quantity == null) issues.push(`items[${i}].quantity is missing`);
                    else if (!Number.isInteger(item.quantity)) issues.push(`items[${i}].quantity must be an integer`);
                });
            }
        }
    },
    recommendationsContext: {
        label: 'Recommendations',
        nonEmptyArrays: ['units'],
        check(ctx, issues, options) {
            if (!Array.isArray(ctx.units)) return;
            const knownUnitIds = options && options.knownUnitIds;
            if (knownUnitIds && knownUnitIds.size === 0 && ctx.units.some(u => u && u.unitId)) {
                issues.push('unitId not verified: no recs-api-response-received event captured yet');
            }
            ctx.units.forEach((unit, i) => {
                if (!unit.unitId) issues.push(`units[${i}].unitId is missing`);
                else {
                    // With no API response captured there is nothing to compare against (warned above)
                    if (knownUnitIds && knownUnitIds.size > 0 && !knownUnitIds.has(unit.unitId)) {
                        issues.push(`units[${i}].unitId "${unit.unitId}" was not received in any recs-api-response-received event`);
                    }
                    if (Array.isArray(unit.products)) {
                        unit.products.forEach((product, j) => {
                            if (product && product.unitId != null && product.unitId !== unit.unitId) {
                                issues.push(`units[${i}].products[${j}].unitId "${product.unitId}" does not match units[${i}].unitId "${unit.unitId}"`);
                            }
                        });
                    }
                }
                // Snowplow uses 'name'; ACDL uses 'unitName'
                if (!unit.unitName && !unit.name) issues.push(`units[${i}].unitName is missing`);
                // Snowplow uses 'recType'; ACDL uses 'typeId'
                if (!unit.typeId && !unit.recType) issues.push(`units[${i}].typeId is missing`);
                // Snowplow omits products array but provides itemsCount
                const hasProducts = (Array.isArray(unit.products) && unit.products.length > 0) || unit.itemsCount > 0;
                if (!hasProducts) issues.push(`units[${i}].products is empty or missing`);
            });
        }
    },
    searchInput: {
        label: 'Search Input',
        // query is intentionally not required — PLP category listing requests fetch
        // "all products in a category" with an empty query, which is valid.
        requiredFields: ['searchUnitId', 'searchRequestId', 'page', 'perPage'],
        check(ctx, issues) {
            if (!Array.isArray(ctx.queryTypes) || ctx.queryTypes.length === 0) {
                issues.push('queryTypes must be a non-empty array');
            }
        }
    },
    searchResults: {
        label: 'Search Results',
        requiredFields: ['searchUnitId', 'searchRequestId', 'page', 'perPage', 'productCount', 'categoryCount', 'suggestionCount'],
        check(ctx, issues) {
            for (const f of ['products', 'categories', 'suggestions', 'facets']) {
                if (!Array.isArray(ctx[f])) issues.push(`${f} must be an array`);
            }
        }
    },
    searchResultProduct: {
        label: 'Search Result Product',
        requiredFields: ['name', 'sku', 'url', 'price', 'rank']
    }
};

function validateContext(contextKey, ctx, options) {
    if (ctx == null) return ['context is null or missing'];
    if (typeof ctx !== 'object') return [`expected object, got ${typeof ctx}`];

    const v = CONTEXT_VALIDATORS[contextKey];
    if (!v) return [];

    const issues = [];
    for (const field of (v.requiredFields || [])) {
        const val = ctx[field];
        if (val == null || val === '') issues.push(`${field} is missing or empty`);
    }
    for (const field of (v.nonEmptyArrays || [])) {
        const val = ctx[field];
        if (!Array.isArray(val) || val.length === 0) issues.push(`${field} must be a non-empty array`);
    }
    if (typeof v.check === 'function') v.check(ctx, issues, options);
    return issues;
}

// Unit ids handed out by the Recommendations API: every unit in recs-api-response-received events.
// Other recs events (unit view/render/click) must reference one of these.
function collectApiUnitIds(apiResponseOccurrences) {
    const ids = new Set();
    for (const occ of (apiResponseOccurrences || [])) {
        const units = occ.eventInfo && occ.eventInfo.recommendationsContext && occ.eventInfo.recommendationsContext.units;
        if (!Array.isArray(units)) continue;
        for (const unit of units) {
            if (unit && unit.unitId) ids.add(unit.unitId);
        }
    }
    return ids;
}

// ── Data-store contract (Snowplow-sourced events) ────────────────────────────
// The collector answers "200 ok" even for events that enrichment later moves to the
// bad bucket. These checks replicate the schema rules that cause such rejections, so a
// failing event can be flagged "rejected by the data store" while the developer is still
// looking at it. Only applied to events captured from Snowplow beacons (options.snowplow);
// ACDL events use a different payload shape.
//
// A finding is { reject, text, silent }:
//   reject — the data store rejects the whole event (required property missing / wrong type)
//   silent — already reported by the generic validator, only needed to set the reject flag

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isNonEmptyString = v => typeof v === 'string' && v.trim() !== '';
const isInteger = (v, min) => Number.isInteger(v) && v >= min;

function missingText(path, schema) {
    return `$.${path}: is missing but it is required (${schema})`;
}

function typeText(path, expected, schema) {
    return `$.${path}: expected ${expected} (${schema})`;
}

const SCHEMA_STOREFRONT = 'storefront-instance 3-0-x';
const SCHEMA_UNIT = 'recommendation-unit 1-0-4';
const SCHEMA_ITEM = 'recommended-item 1-0-4';

function contractStorefrontInstance(ctx) {
    const findings = [];
    const strings = [
        'environmentId', 'environment', 'storeUrl', 'baseCurrencyCode', 'storeViewCurrencyCode',
        'storeCode', 'storeViewCode', 'websiteCode', 'storeName', 'storeViewName', 'websiteName',
        'storefrontTemplate'
    ];
    for (const f of strings) {
        if (ctx[f] == null || ctx[f] === '') findings.push({ reject: true, silent: true });
        else if (typeof ctx[f] !== 'string') findings.push({ reject: true, text: typeText(f, 'string', SCHEMA_STOREFRONT) });
    }
    for (const f of ['storeId', 'storeViewId', 'websiteId']) {
        if (ctx[f] == null) findings.push({ reject: true, silent: true });
        else if (!isInteger(ctx[f], 0)) findings.push({ reject: true, text: typeText(f, 'integer (not a quoted string)', SCHEMA_STOREFRONT) });
    }
    return findings;
}

function contractRecommendedItem(item, prefix) {
    const findings = [];
    const need = (cond, path, expected) => {
        if (cond) return;
        findings.push({
            reject: true,
            text: item[path] == null ? missingText(`${prefix}.${path}`, SCHEMA_ITEM) : typeText(`${prefix}.${path}`, expected, SCHEMA_ITEM)
        });
    };
    need(isNonEmptyString(item.unitId), 'unitId', 'string');
    need(isInteger(item.serviceRank, 1), 'serviceRank', 'integer >= 1');
    need(isInteger(item.displayRank, 1), 'displayRank', 'integer >= 1');
    need(isNonEmptyString(item.name), 'name', 'string');
    need(isNonEmptyString(item.sku), 'sku', 'string');
    need(isNonEmptyString(item.url), 'url', 'string');
    need(isNonEmptyString(item.currencyCode), 'currencyCode', 'string');

    const prices = item.prices;
    const priceOk = p => p && typeof p.final === 'number' && typeof p.regular === 'number';
    if (!prices || typeof prices !== 'object') {
        findings.push({ reject: true, text: missingText(`${prefix}.prices`, SCHEMA_ITEM) });
    } else if (!priceOk(prices.maximum) || !priceOk(prices.minimum)) {
        findings.push({ reject: true, text: typeText(`${prefix}.prices`, 'maximum and minimum, each { final, regular } as numbers', SCHEMA_ITEM) });
    }
    if (!isNonEmptyString(item.imageUrl)) {
        findings.push({ reject: false, text: `${prefix}.imageUrl is empty or null — accepted today, but the unit carries no product image` });
    }
    return findings;
}

function contractRecommendationUnit(unit, i, eventName) {
    const p = `units[${i}]`;
    const findings = [];
    const need = (cond, field, expected) => {
        if (cond) return;
        findings.push({
            reject: true,
            text: unit[field] == null || unit[field] === ''
                ? missingText(field, SCHEMA_UNIT) + (field === 'placement' ? ' — add placement (for example "below-main-content") or update the Storefront Events SDK' : '')
                : typeText(field, expected, SCHEMA_UNIT)
        });
    };
    need(isNonEmptyString(unit.name), 'name', 'string');
    need(isNonEmptyString(unit.unitId), 'unitId', 'string');
    need(isInteger(unit.itemsCount, 0), 'itemsCount', 'integer >= 0');
    need(isInteger(unit.backupsCount, 0), 'backupsCount', 'integer >= 0');
    need(isNonEmptyString(unit.configType), 'configType', 'string');
    need(isNonEmptyString(unit.source), 'source', 'string');
    need(isNonEmptyString(unit.recType), 'recType', 'string');
    need(isNonEmptyString(unit.placement), 'placement', 'string');

    if (isNonEmptyString(unit.unitId) && !UUID_RE.test(unit.unitId)) {
        findings.push({ reject: false, text: `${p}.unitId "${unit.unitId}" is not a UUID` });
    }
    if (isNonEmptyString(unit.configType) && !['preconfigured', 'custom'].includes(unit.configType)) {
        findings.push({ reject: false, text: `${p}.configType "${unit.configType}" is not "preconfigured" or "custom"` });
    }
    if (isNonEmptyString(unit.source) && !['api', 'local', 'cache'].includes(unit.source)) {
        findings.push({ reject: false, text: `${p}.source "${unit.source}" is not "api", "local" or "cache"` });
    }

    const products = Array.isArray(unit.products) ? unit.products : [];
    const isClick = eventName === 'recs-item-click' || eventName === 'recs-item-add-to-cart-click';
    const needsItems = eventName === 'recs-unit-impression-render' || eventName === 'recs-api-response-received' || isClick;
    if (needsItems && isInteger(unit.itemsCount, 1) && products.length === 0) {
        findings.push({ reject: false, text: `${p}: no recommended-item contexts sent — the dashboard cannot join SKUs to this unit` });
    }
    if (isClick && products.length !== 1 && products.length !== 0) {
        findings.push({ reject: false, text: `${p}: a click event should carry exactly the clicked item (${products.length} sent)` });
    }
    if (!isClick && products.length > 0 && isInteger(unit.itemsCount, 0) && products.length !== unit.itemsCount) {
        findings.push({ reject: false, text: `${p}.itemsCount is ${unit.itemsCount} but ${products.length} recommended-item contexts were sent` });
    }
    products.forEach((item, j) => {
        if (item && typeof item === 'object') findings.push(...contractRecommendedItem(item, `${p}.products[${j}]`));
    });
    return findings;
}

// Returns the findings for one context of one event, or [] when the contract has no rule for it.
function contractFindings(contextKey, ctx, eventName) {
    if (ctx == null || typeof ctx !== 'object') return [];
    if (contextKey === 'storefrontInstanceContext') return contractStorefrontInstance(ctx);
    if (contextKey === 'recommendationsContext' && Array.isArray(ctx.units)) {
        return ctx.units.flatMap((unit, i) => unit && typeof unit === 'object' ? contractRecommendationUnit(unit, i, eventName) : []);
    }
    return [];
}

function isSnowplowOccurrence(occ) {
    return !!occ && (occ.source === 'snowplow' || occ.source === 'snowplow-beacon');
}

// options.knownUnitIds — Set from collectApiUnitIds(); the API response event itself is the
// source of truth, so it is not checked against it.
// options.snowplow — apply the data-store contract (set for Snowplow-sourced events).
function validateEvent(eventConfig, eventInfo, options) {
    const contextResults = [];
    let hasIssues = false;
    let willBeRejected = false;
    const rejections = [];
    const ctxOptions = eventConfig.acdlEvent === 'recs-api-response-received' ? {} : (options || {});

    for (const ctxKey of eventConfig.contexts) {
        const ctx = eventInfo[ctxKey];
        const present = ctx != null;
        const issues = present ? validateContext(ctxKey, ctx, ctxOptions) : ['context is missing'];
        let rejected = false;
        if (present && options && options.snowplow) {
            for (const f of contractFindings(ctxKey, ctx, eventConfig.acdlEvent)) {
                if (f.reject) { rejected = true; if (f.text) rejections.push(f.text); }
                if (f.text) issues.push((f.reject ? 'Rejected by the data store — ' : 'Check — ') + f.text);
            }
        }
        const label = (CONTEXT_VALIDATORS[ctxKey] || {}).label || ctxKey;
        if (!present || issues.length > 0) hasIssues = true;
        if (rejected) willBeRejected = true;
        contextResults.push({ key: ctxKey, label, present, issues, rejected });
    }

    return { contextResults, hasIssues, willBeRejected, rejections };
}

// Validates one captured occurrence, choosing the right options for its source.
function validateOccurrence(eventConfig, occ, knownUnitIds) {
    return validateEvent(eventConfig, (occ && occ.eventInfo) || {}, {
        knownUnitIds,
        snowplow: isSnowplowOccurrence(occ)
    });
}


// ── Recommendations mode check ───────────────────────────────────────────────
// The Product Recommendations dashboard joins its statistics on the unitId of a unit
// created in Commerce Admin. Units loaded with /precs/preconfigured keep that id;
// units requested with /precs/recommendations (custom mode, e.g. AEM component with a
// fixed recommendation type) get an id generated on the page, usually new on every load,
// so their statistics can never be matched.

const RECS_CALL_PATTERN = /\/precs\/(recommendations|preconfigured)(?:[/?#]|$)/i;

function recsModeFromUrl(url) {
    const m = RECS_CALL_PATTERN.exec(url || '');
    if (!m) return null;
    return m[1].toLowerCase() === 'preconfigured' ? 'preconfigured' : 'custom';
}

// Units named in a Recommendations API request or response body:
// [{ unitId, unitName, signals }] — signals are the rankerBlended[].signal names of a request unit
function parseRecsUnits(bodyText) {
    if (!bodyText) return [];
    try {
        const body = JSON.parse(bodyText);
        const out = [];
        for (const u of (Array.isArray(body.units) ? body.units : [])) {
            if (!u || !u.unitId) continue;
            const signals = (Array.isArray(u.rankerBlended) ? u.rankerBlended : [])
                .map(r => r && r.signal).filter(Boolean);
            out.push({ unitId: String(u.unitId), unitName: u.unitName || u.name || null, signals });
        }
        for (const id of (Array.isArray(body.unitIds) ? body.unitIds : [])) {
            if (id) out.push({ unitId: String(id), unitName: null, signals: [] });
        }
        return out;
    } catch (_) { return []; }
}

// pageType of a Recommendations API request body (CMS, Product, Category, Cart, ...)
function parseRecsPageType(bodyText) {
    try { return JSON.parse(bodyText || '{}').pageType || null; } catch (_) { return null; }
}

function shortUnitId(id) {
    return id && id.length > 12 ? id.slice(0, 8) + '…' : id;
}

function parseAdminUnitIds(text) {
    return new Set(String(text || '').split(/[\s,;]+/).map(s => s.trim().toLowerCase()).filter(Boolean));
}

// calls       — [{ mode: 'custom'|'preconfigured', loadKey, units: [{ unitId, unitName }] }]
// occurrences — captured events (only Snowplow-sourced ones carry configType/name on the unit)
// adminIds    — Set of lower-cased Commerce Admin unit ids (may be empty)
// Returns { units: [{ name, modes, ids, loads }], flags: [{ level: 'ok'|'warn'|'info', text }] }
function analyzeRecsMode(calls, occurrences, adminIds) {
    const byName = new Map();
    const entryFor = name => {
        const key = name || '(unnamed unit)';
        if (!byName.has(key)) byName.set(key, { name: key, modes: new Set(), ids: new Set(), loads: new Set() });
        return byName.get(key);
    };

    const customIds = new Set();
    for (const call of calls) {
        for (const u of call.units) {
            const e = entryFor(u.unitName);
            e.modes.add(call.mode);
            e.ids.add(u.unitId);
            if (call.loadKey) e.loads.add(call.loadKey);
            if (call.mode === 'custom') customIds.add(u.unitId);
        }
    }

    const eventUnits = [];
    for (const occ of occurrences) {
        if (!isSnowplowOccurrence(occ)) continue;
        const units = occ.eventInfo && occ.eventInfo.recommendationsContext && occ.eventInfo.recommendationsContext.units;
        if (!Array.isArray(units)) continue;
        for (const u of units) {
            if (!u || !u.unitId) continue;
            eventUnits.push(u);
            entryFor(u.name).ids.add(u.unitId);
        }
    }

    const flags = [];
    const customCalls = calls.filter(c => c.mode === 'custom');
    const preCalls = calls.filter(c => c.mode === 'preconfigured');

    if (calls.length === 0) {
        flags.push({ level: 'info', text: 'No Recommendations API call captured. Reload the page with DevTools open to see whether units are loaded with /precs/preconfigured or /precs/recommendations.' });
    } else if (customCalls.length === 0) {
        flags.push({ level: 'ok', text: `All ${calls.length} Recommendations API call${calls.length > 1 ? 's use' : ' uses'} /precs/preconfigured (units created in Commerce Admin).` });
    } else {
        flags.push({
            level: 'warn',
            text: `${customCalls.length} of ${calls.length} Recommendations API call${calls.length > 1 ? 's use' : ' uses'} /precs/recommendations (custom mode). Units in custom mode get an id generated on the page, so Commerce Admin cannot show statistics for them. Load them with /precs/preconfigured (for example fetchPreconfigured()).`
        });
    }

    for (const e of byName.values()) {
        if (e.ids.size < 2) continue;
        const ids = [...e.ids].map(shortUnitId).join(', ');
        const custom = e.modes.has('custom');
        flags.push({
            level: 'warn',
            text: `"${e.name}" has ${e.ids.size} different unitIds (${ids}). ${custom ? 'The id is regenerated on page load, so statistics cannot be matched to a unit.' : 'A unit should keep one id; check that these are different units.'}`
        });
    }

    const claimsPreconfigured = eventUnits.filter(u => u.configType === 'preconfigured');
    if (claimsPreconfigured.length > 0) {
        const fromCustom = claimsPreconfigured.filter(u => customIds.has(u.unitId));
        if (fromCustom.length > 0) {
            flags.push({ level: 'warn', text: `${fromCustom.length} event unit${fromCustom.length > 1 ? 's say' : ' says'} configType "preconfigured" but the unitId comes from a /precs/recommendations (custom) call.` });
        } else if (calls.length > 0 && preCalls.length === 0) {
            flags.push({ level: 'warn', text: 'Events say configType "preconfigured" but no /precs/preconfigured call was captured.' });
        }
    }

    if (adminIds && adminIds.size > 0) {
        const eventIds = new Set(eventUnits.map(u => u.unitId));
        for (const call of calls) for (const u of call.units) eventIds.add(u.unitId);
        const unknown = [...eventIds].filter(id => !adminIds.has(String(id).toLowerCase()));
        if (unknown.length > 0) {
            flags.push({ level: 'warn', text: `${unknown.length} unitId${unknown.length > 1 ? 's' : ''} not in the Commerce Admin list: ${unknown.slice(0, 6).map(shortUnitId).join(', ')}${unknown.length > 6 ? ', …' : ''}` });
        } else if (eventIds.size > 0) {
            flags.push({ level: 'ok', text: `All ${eventIds.size} unitId${eventIds.size > 1 ? 's' : ''} seen are in the Commerce Admin list.` });
        }
    }

    const units = [...byName.values()].map(e => ({
        name: e.name,
        modes: [...e.modes],
        ids: [...e.ids],
        loads: e.loads.size
    }));
    return { units, flags };
}

// ── Pipeline checks ──────────────────────────────────────────────────────────
// Automates the manual steps of "Verify event collection" in the Adobe Commerce storefront
// events documentation, and the required-events table of the Product Recommendations dashboard.

// Dashboard column → required events (documentation names) and join field.
// DASHBOARD_EVENT_KEYS maps the documentation names to the event keys used in this extension.
const DASHBOARD_EVENT_KEYS = {
    'page-view':              'page-view',
    'recs-request-sent':      'recs-api-request-sent',
    'recs-response-received': 'recs-api-response-received',
    'recs-unit-render':       'recs-unit-impression-render',
    'recs-unit-view':         'recs-unit-view',
    'recs-item-click':        'recs-item-click',
    'recs-add-to-cart-click': 'recs-item-add-to-cart-click',
    'place-order':            'place-order'
};

const DASHBOARD_COLUMNS = [
    { column: 'Impressions', join: 'unitId',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-unit-render'] },
    { column: 'Views', join: 'unitId',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-unit-render', 'recs-unit-view'] },
    { column: 'Clicks', join: 'unitId',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-item-click', 'recs-add-to-cart-click'] },
    { column: 'Revenue', join: 'unitId, sku, parentSku',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-item-click', 'recs-add-to-cart-click', 'place-order'] },
    { column: 'LT Revenue', join: 'unitId, sku, parentSku',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-item-click', 'recs-add-to-cart-click', 'place-order'] },
    { column: 'CTR', join: 'unitId, sku, parentSku',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-unit-render', 'recs-item-click', 'recs-add-to-cart-click'] },
    { column: 'vCTR', join: 'unitId, sku, parentSku',
      events: ['page-view', 'recs-request-sent', 'recs-response-received', 'recs-unit-render', 'recs-unit-view', 'recs-item-click', 'recs-add-to-cart-click'] }
];

// State of one required event, from what was captured:
//   missing        — not captured at all
//   datalayer-only — fired in the data layer but no collector beacon was captured (consent, ad blocker, ...)
//   rejected       — beacon captured, but the data-store contract says enrichment rejects it
//   warn           — beacon captured with non-blocking findings
//   ok             — beacon captured and valid
function dashboardEventState(occurrences, eventConfig, knownUnitIds) {
    if (!occurrences || occurrences.length === 0) return 'missing';
    const sent = occurrences.filter(isSnowplowOccurrence);
    if (sent.length === 0) return 'datalayer-only';
    const { hasIssues, willBeRejected } = validateOccurrence(eventConfig, sent[sent.length - 1], knownUnitIds);
    if (willBeRejected) return 'rejected';
    return hasIssues ? 'warn' : 'ok';
}

// eventMap — Map<eventKey, occurrence[]>. Returns [{ column, join, ready, events: [{ name, state }] }]
function analyzeDashboardReadiness(eventMap, knownUnitIds) {
    return DASHBOARD_COLUMNS.map(col => {
        const events = col.events.map(name => {
            const key = DASHBOARD_EVENT_KEYS[name];
            const config = ALL_EVENTS.find(e => e.acdlEvent === key);
            return { name, state: config ? dashboardEventState(eventMap.get(key), config, knownUnitIds) : 'missing' };
        });
        return { column: col.column, join: col.join, ready: events.every(e => e.state === 'ok' || e.state === 'warn'), events };
    });
}

// requests    — [{ loadKey, pageUrl, status, events }] one per collector (tp2 / i?tv=) request
// occurrences — captured events (ACDL events have no `source`)
// Returns { loads: [{ pageUrl, requests, events, statuses }], flags: [{ level, text }] }
function analyzeCollector(requests, occurrences) {
    const flags = [];
    const loads = new Map();
    for (const r of requests) {
        const key = r.loadKey || 'load';
        if (!loads.has(key)) loads.set(key, { pageUrl: r.pageUrl || '', requests: 0, events: 0, statuses: new Map() });
        const l = loads.get(key);
        l.requests++;
        l.events += r.events || 0;
        if (!l.pageUrl && r.pageUrl) l.pageUrl = r.pageUrl;
        l.statuses.set(r.status, (l.statuses.get(r.status) || 0) + 1);
    }

    const dataLayerEvents = occurrences.filter(o => !o.source).length;
    const failed = requests.filter(r => !(r.status >= 200 && r.status < 300));
    const blocked = requests.filter(r => !r.status);

    if (requests.length === 0) {
        flags.push(dataLayerEvents > 0
            ? { level: 'warn', text: `${dataLayerEvents} event${dataLayerEvents > 1 ? 's' : ''} fired in the data layer but no request to the collector (tp2) was captured. Accept the cookie banner and disable ad blockers; if Cookie Restriction Mode is enabled, no behavioral data is collected until the shopper consents. If DevTools was opened after the page loaded, reload the page.` }
            : { level: 'info', text: 'No collector (tp2) request captured yet. Reload the page with DevTools open, accept the cookie banner and disable ad blockers.' });
    } else {
        if (blocked.length > 0) {
            flags.push({ level: 'warn', text: `${blocked.length} collector request${blocked.length > 1 ? 's' : ''} failed without an HTTP status — blocked by an ad blocker, a Content-Security-Policy or the network.` });
        }
        const bad = failed.filter(r => r.status);
        if (bad.length > 0) {
            const codes = [...new Set(bad.map(r => r.status))].join(', ');
            flags.push({ level: 'warn', text: `${bad.length} collector request${bad.length > 1 ? 's' : ''} returned HTTP ${codes} instead of 200.` });
        }
        if (failed.length === 0) {
            flags.push({ level: 'ok', text: `${requests.length} collector request${requests.length > 1 ? 's' : ''} sent, all answered 2xx. Note: the collector answers 200 even for events that enrichment rejects later — check the event details for "rejected by the data store".` });
        }
    }

    return {
        loads: [...loads.values()].map(l => ({
            pageUrl: l.pageUrl,
            requests: l.requests,
            events: l.events,
            statuses: [...l.statuses].map(([s, n]) => `${s || 'failed'}${n > 1 ? ` ×${n}` : ''}`).join(', ')
        })),
        flags
    };
}


// ── Recommendation types ─────────────────────────────────────────────────────
// Source: "Recommendation Type" table of
// https://developer.adobe.com/commerce/services/shared-services/storefront-events/#recommendation-type
// Each recommendation type is trained on behavioral events; a type only gets data when its
// events reach the data store. A type can list several variants (events + pages).

const STOREFRONT_EVENTS_DOC = 'https://developer.adobe.com/commerce/services/shared-services/storefront-events/';

// Event names used in the documentation → event keys used in this extension
const REC_EVENT_KEYS = {
    'page-view':    'page-view',
    'product-view': 'product-page-view',
    'add-to-cart':  'add-to-cart',
    'place-order':  'place-order'
};

// Documentation page names → pageType values of the Recommendations API request
const REC_PAGE_TYPES = {
    'Product detail page':  ['Product'],
    'Product listing page': ['Category'],
    'Cart':                 ['Cart'],
    'Cart/Checkout':        ['Cart', 'Checkout'],
    'Wish List':            [],
    'Wishlist':             []
};

// signals — ranker signal names of the /precs API that train this type. Observed on real
// storefronts: most_viewed, viewed_viewed, recently_viewed, more_like_this. The others are
// inferred from the type names and matched loosely by recTypeForSignal().
const REC_TYPES = [
    { id: 'most-viewed', name: 'Most Viewed', signals: ['most_viewed'],
      variants: [{ events: ['page-view', 'product-view'], pages: ['Product detail page'] }] },
    { id: 'most-purchased', name: 'Most Purchased', signals: ['most_purchased'],
      variants: [{ events: ['page-view', 'place-order'], pages: ['Cart/Checkout'] }] },
    { id: 'most-added-to-cart', name: 'Most added to cart', signals: ['most_added_to_cart'],
      variants: [{ events: ['page-view', 'add-to-cart'], pages: ['Product detail page', 'Product listing page', 'Cart', 'Wish List'] }] },
    { id: 'viewed-viewed', name: 'Viewed this, viewed that', signals: ['viewed_viewed'],
      variants: [{ events: ['page-view', 'product-view'], pages: ['Product detail page'] }] },
    { id: 'viewed-bought', name: 'Viewed this, bought that', signals: ['viewed_bought'],
      variants: [{ events: ['page-view', 'product-view'], pages: ['Product detail page', 'Cart/Checkout'] }] },
    { id: 'bought-bought', name: 'Bought this, bought that', signals: ['bought_bought'],
      variants: [{ events: ['page-view', 'product-view'], pages: ['Product detail page'] }] },
    { id: 'trending', name: 'Trending', signals: ['trending'],
      variants: [{ events: ['page-view', 'product-view'], pages: ['Product detail page'] }] },
    { id: 'conversion-view-purchase', name: 'Conversion: View to purchase', signals: ['conversion_view_purchase'],
      variants: [
          { events: ['page-view', 'product-view'], pages: ['Product detail page'] },
          { events: ['page-view', 'place-order'],  pages: ['Cart/Checkout'] }
      ] },
    { id: 'conversion-view-cart', name: 'Conversion: View to cart', signals: ['conversion_view_cart'],
      variants: [
          { events: ['page-view', 'product-view'], pages: ['Product detail page'] },
          { events: ['page-view', 'add-to-cart'],  pages: ['Product detail page', 'Product listing page', 'Cart', 'Wishlist'] }
      ] }
];

// Signal name → REC_TYPES entry (or null for signals outside the documentation table,
// such as recently_viewed and more_like_this)
function recTypeForSignal(signal) {
    const n = String(signal || '').toLowerCase().replace(/[^a-z0-9]+/g, '_');
    const exact = REC_TYPES.find(t => t.signals.includes(n));
    if (exact) return exact;
    if (n.includes('conversion') && n.includes('purchase')) return REC_TYPES.find(t => t.id === 'conversion-view-purchase');
    if (n.includes('conversion') && n.includes('cart')) return REC_TYPES.find(t => t.id === 'conversion-view-cart');
    if (n.includes('added') && n.includes('cart')) return REC_TYPES.find(t => t.id === 'most-added-to-cart');
    if (n.includes('purchased')) return REC_TYPES.find(t => t.id === 'most-purchased');
    return null;
}

// Does a request pageType fall inside the pages the documentation lists for the type?
function recTypePageMatches(type, pageType) {
    if (!type || !pageType) return null;
    const allowed = new Set();
    let known = false;
    for (const v of type.variants) {
        for (const page of v.pages) {
            const types = REC_PAGE_TYPES[page] || [];
            if (types.length) known = true;
            types.forEach(t => allowed.add(t.toLowerCase()));
        }
    }
    if (!known) return null;
    return allowed.has(String(pageType).toLowerCase());
}

// eventMap — Map<eventKey, occurrence[]>; calls — recsCalls (units carry signals, calls carry pageType)
// Returns {
//   rows:  [{ type, variantIndex, pages, events: [{ name, state }], status }]   status: ready | incomplete | unseen
//   units: [{ name, ids, signals, type, pageTypes, pageMatches }]
// }
function analyzeRecTypes(eventMap, knownUnitIds, calls) {
    const rows = [];
    for (const type of REC_TYPES) {
        type.variants.forEach((variant, variantIndex) => {
            const events = variant.events.map(name => {
                const key = REC_EVENT_KEYS[name];
                const config = ALL_EVENTS.find(e => e.acdlEvent === key);
                return { name, state: config ? dashboardEventState(eventMap.get(key), config, knownUnitIds) : 'missing' };
            });
            const good = e => e.state === 'ok' || e.state === 'warn';
            const status = events.every(good) ? 'ready' : events.some(e => e.state !== 'missing') ? 'incomplete' : 'unseen';
            rows.push({ type, variantIndex, pages: variant.pages, events, status });
        });
    }

    const byUnit = new Map();
    for (const call of (calls || [])) {
        for (const u of call.units) {
            if (!u.signals || u.signals.length === 0) continue;
            const key = u.unitName || '(unnamed unit)';
            if (!byUnit.has(key)) byUnit.set(key, { name: key, ids: new Set(), signals: new Set(), pageTypes: new Set() });
            const e = byUnit.get(key);
            e.ids.add(u.unitId);
            u.signals.forEach(sig => e.signals.add(sig));
            if (call.pageType) e.pageTypes.add(call.pageType);
        }
    }
    const units = [...byUnit.values()].map(e => {
        const signals = [...e.signals];
        const type = signals.map(recTypeForSignal).find(Boolean) || null;
        const pageTypes = [...e.pageTypes];
        const matches = pageTypes.map(p => recTypePageMatches(type, p));
        return {
            name: e.name,
            ids: [...e.ids],
            signals,
            type,
            pageTypes,
            pageMatches: matches.includes(false) ? false : matches.includes(true) ? true : null
        };
    });
    return { rows, units };
}

// ── Per-event guidance ───────────────────────────────────────────────────────
// Snippets are the "Usage" examples of github.com/adobe/commerce-events (examples/events/*.md).
// Events without a confirmed example only link to the reference.

const EVENT_GUIDE = {
    'page-view':                   { anchor: 'pageview' },
    'product-page-view':           { anchor: 'productpageview' },
    'add-to-cart':                 { anchor: 'addtocart' },
    'recs-api-request-sent':       { snippet: 'mse.publish.recsRequestSent();' },
    'recs-api-response-received':  { note: 'Set the recommendations context with the units and products of the response before publishing the event.' },
    'recs-unit-impression-render': { anchor: 'impression-render',
        snippet: 'mse.context.setRecommendations(recommendationsCtx);\nmse.publish.recsUnitRender({ unitId });' },
    'recs-unit-view':              { anchor: 'view',
        snippet: 'mse.context.setRecommendations(recommendationsCtx);\nmse.publish.recsUnitView({ unitId });' },
    'recs-item-click':             { anchor: 'rec-click',
        snippet: '// productId must match a product in the unit\'s items\nmse.context.setRecommendations(recommendationsCtx);\nmse.publish.recsItemClick({ unitId, productId });' },
    'recs-item-add-to-cart-click': { anchor: 'rec-add-to-cart-click' },
    'api-request-sent':            { anchor: 'searchrequestsent',
        snippet: 'mse.context.setSearchInput(searchInputCtx);\nmse.publish.searchRequestSent("search-bar");' },
    'api-response-received':       { anchor: 'searchresponsereceived' },
    'results-view':                { anchor: 'searchresultsview' },
    'product-click':               { anchor: 'searchproductclick' }
};

function eventDocUrl(eventKey) {
    const g = EVENT_GUIDE[eventKey];
    return g && g.anchor
        ? `${STOREFRONT_EVENTS_DOC}reference/storefront-events#${g.anchor}`
        : STOREFRONT_EVENTS_DOC;
}

// Dashboard columns whose required events include this event key
function dashboardColumnsUsing(eventKey) {
    const docName = Object.keys(DASHBOARD_EVENT_KEYS).find(n => DASHBOARD_EVENT_KEYS[n] === eventKey);
    if (!docName) return [];
    return DASHBOARD_COLUMNS.filter(c => c.events.includes(docName)).map(c => c.column);
}
