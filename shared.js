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

// options.knownUnitIds — Set from collectApiUnitIds(); the API response event itself is the
// source of truth, so it is not checked against it.
function validateEvent(eventConfig, eventInfo, options) {
    const contextResults = [];
    let hasIssues = false;
    const ctxOptions = eventConfig.acdlEvent === 'recs-api-response-received' ? {} : (options || {});

    for (const ctxKey of eventConfig.contexts) {
        const ctx = eventInfo[ctxKey];
        const present = ctx != null;
        const issues = present ? validateContext(ctxKey, ctx, ctxOptions) : ['context is missing'];
        const label = (CONTEXT_VALIDATORS[ctxKey] || {}).label || ctxKey;
        if (!present || issues.length > 0) hasIssues = true;
        contextResults.push({ key: ctxKey, label, present, issues });
    }

    return { contextResults, hasIssues };
}
