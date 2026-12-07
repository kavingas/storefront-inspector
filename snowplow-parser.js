'use strict';

// Shared Snowplow beacon decoding/parsing logic, namespaced under a single global
// (SnowplowParser) since this file is also loaded into the inspected page's MAIN
// world — leaving several generically-named globals there would risk colliding
// with the page's own code.
//
// Loaded in two contexts:
//   - panel.js (devtools panel)        — parses chrome.devtools.network HAR entries
//   - injected.js (page MAIN world)    — parses navigator.sendBeacon calls directly,
//                                        so beacons fired right before a navigation
//                                        (e.g. Live Search "product-click") are still
//                                        captured even if the network layer never
//                                        reports the request as finished.

const SnowplowParser = (function () {
    const SP_URL_PATTERN = /^[^:]+:\/\/[^/?#;]+(\/[^/]+)*?\/(i\?(tv=|.*&tv=)|(com\.snowplowanalytics\.snowplow|collector)\/tp2)/i;

    function b64Decode(s) {
        try {
            // Snowplow uses URL-safe base64 (- and _ instead of + and /)
            const standard = s.replace(/-/g, '+').replace(/_/g, '/');
            return decodeURIComponent(escape(atob(standard)));
        } catch (_) { return null; }
    }

    // Snowplow schema path segment → ACDL context key (real schemas omit the "-context" suffix)
    const SP_SCHEMA_TO_CONTEXT = {
        'product':             'productContext',
        'storefront-instance': 'storefrontInstanceContext',
        'shopping-cart':       'shoppingCartContext',
        'order':               'orderContext',
        'changed-products':    'changedProductsContext',
        'recommendations':     'recommendationsContext',
    };

    // "iglu:com.adobe.magento.entity/storefront-instance/jsonschema/3-0-3" → "storefrontInstanceContext"
    function schemaNameToKey(schemaUri) {
        const name = schemaUri.split('/')[1] || '';
        return SP_SCHEMA_TO_CONTEXT[name] || name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
    }

    function parseSnowplowParams(params) {
        let eventName = null;
        const eventInfo = {};

        // Self-describing (unstructured) event — ue_px is base64url, ue_pr is plain JSON
        const rawUe = params.get('ue_px') || params.get('ue_pr');
        if (rawUe) {
            const text = params.has('ue_px') ? b64Decode(rawUe) : rawUe;
            if (text) {
                try {
                    // { schema: "iglu:...unstruct_event...", data: { schema: "iglu:.../event-name/...", data: {...} } }
                    const ue = JSON.parse(text);
                    const innerSchema = ue?.data?.schema || '';
                    const eventSlug = innerSchema.split('/')[1];
                    if (eventSlug) eventName = eventSlug;
                    Object.assign(eventInfo, ue?.data?.data || {});
                } catch (_) {}
            }
        }

        // Fallback for page-view (e=pv) and structured events (e=se)
        if (!eventName) {
            const e = params.get('e');
            if (e === 'pv') eventName = 'page-view';
            else if (e === 'pp') eventName = 'page-ping';
            else if (e === 'se') {
                const cat = params.get('se_ca');
                const act = params.get('se_ac');
                if (cat === 'product' && act === 'view') {
                    eventName = 'product-page-view';
                } else if (cat === 'recommendation-unit') {
                    const SP_REC_ACTION = {
                        'view':                  'recs-unit-view',
                        'impression-render':     'recs-unit-impression-render',
                        'rec-click':             'recs-item-click',
                        'rec-add-to-cart-click': 'recs-item-add-to-cart-click',
                        // prefixed to avoid colliding with the Live Search events of the same se_action
                        'api-request-sent':      'recs-api-request-sent',
                        'api-response-received': 'recs-api-response-received',
                    };
                    eventName = SP_REC_ACTION[act] || null;
                } else {
                    eventName = act || cat || null;
                }
            }
        }

        // Contexts — cx is base64url, co is plain JSON
        const rawCtx = params.get('cx') || params.get('co');
        if (rawCtx) {
            const text = params.has('cx') ? b64Decode(rawCtx) : rawCtx;
            if (text) {
                try {
                    // { schema: "iglu:...contexts...", data: [ { schema: "iglu:.../context-name/...", data: {...} } ] }
                    const ctx = JSON.parse(text);
                    const recUnits = [];
                    const recItemsByUnitId = {};
                    for (const entity of (ctx?.data || [])) {
                        const schemaName = (entity.schema || '').split('/')[1];
                        if (schemaName === 'recommendation-unit') {
                            recUnits.push(entity.data);
                        } else if (schemaName === 'recommended-item') {
                            const uid = entity.data?.unitId;
                            if (uid) {
                                if (!recItemsByUnitId[uid]) recItemsByUnitId[uid] = [];
                                recItemsByUnitId[uid].push(entity.data);
                            }
                        } else {
                            const key = schemaNameToKey(entity.schema || '');
                            if (key) eventInfo[key] = entity.data;
                        }
                    }
                    if (recUnits.length > 0) {
                        eventInfo.recommendationsContext = {
                            units: recUnits.map(unit => ({
                                ...unit,
                                products: recItemsByUnitId[unit.unitId] || []
                            }))
                        };
                    }
                } catch (_) {}
            }
        }

        // A standard Snowplow page view (e=pv) with product context is a product-page-view
        if (eventName === 'page-view' && eventInfo.productContext) {
            eventName = 'product-page-view';
        }

        // place-order sends the order increment ID in se_la rather than an order context schema
        if (eventName === 'place-order' && !eventInfo.orderContext && params.get('se_la')) {
            eventInfo.orderContext = { orderId: params.get('se_la') };
        }

        // Snowplow has no "page" context schema — derive pageType from the event name
        if (eventName && !eventInfo.pageContext) {
            const SP_PAGE_TYPE = {
                'product-page-view': 'product',
                'add-to-cart':       'product',
                'place-order':       'checkout',
                'initiate-checkout': 'checkout',
            };
            eventInfo.pageContext = { pageType: SP_PAGE_TYPE[eventName] || 'cms' };
        }

        return { eventName, eventInfo, pageUrl: params.get('url') || '' };
    }

    // Turns a Snowplow POST body (the "payload_data" self-describing JSON envelope) into
    // one param Map per event in the batch.
    function paramSetsFromPostBody(bodyText) {
        const paramSets = [];
        if (!bodyText) return paramSets;
        try {
            const parsed = JSON.parse(bodyText);
            for (const item of (parsed.data || [])) {
                paramSets.push(new Map(Object.entries(item)));
            }
        } catch (_) {}
        return paramSets;
    }

    return { SP_URL_PATTERN, parseSnowplowParams, paramSetsFromPostBody };
})();
