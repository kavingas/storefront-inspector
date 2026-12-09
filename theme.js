'use strict';

// Sets <html data-theme="light|dark"> before first paint (load synchronously in <head>).
// DevTools panels follow the DevTools theme (chrome.devtools.panels.themeName); every other
// extension page follows the operating system preference.
(function () {
    const root = document.documentElement;
    const apply = name => { root.dataset.theme = name === 'dark' ? 'dark' : 'light'; };

    const panels = typeof chrome !== 'undefined' && chrome.devtools && chrome.devtools.panels;
    if (panels && panels.themeName) {
        apply(panels.themeName);
        if (typeof panels.setThemeChangeHandler === 'function') {
            panels.setThemeChangeHandler(apply);
        }
        return;
    }

    const query = window.matchMedia('(prefers-color-scheme: dark)');
    apply(query.matches ? 'dark' : 'light');
    query.addEventListener('change', e => apply(e.matches ? 'dark' : 'light'));
})();
