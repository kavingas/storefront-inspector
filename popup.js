'use strict';

// The popup is a guide only: events are inspected in the DevTools panel, which has access to the
// Network panel data the checks depend on.
document.getElementById('versionBadge').textContent = 'v' + chrome.runtime.getManifest().version;
