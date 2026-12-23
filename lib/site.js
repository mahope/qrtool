// Shared behaviour for every page: theme, display choices and the mobile menu.
// The saved choices are applied by the small inline script at the top of <body>,
// so nothing changes on screen when this file runs.
(function () {
    'use strict';

    const html = document.documentElement;

    // The browser can block storage. Then the choices last until the next page.
    function load(key) {
        try { return localStorage.getItem(key); } catch { return null; }
    }
    function save(key, value) {
        try {
            if (value) localStorage.setItem(key, value);
            else localStorage.removeItem(key);
        } catch { /* storage is blocked */ }
    }

    // Leave the system preference to CSS unless the visitor saved an override.
    const themeToggle = document.getElementById('themeToggle');
    const currentTheme = load('theme');
    if (currentTheme === 'light' || currentTheme === 'dark') html.setAttribute('data-theme', currentTheme);
    if (themeToggle) {
        themeToggle.addEventListener('click', () => {
            const theme = html.getAttribute('data-theme') || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
            const newTheme = theme === 'dark' ? 'light' : 'dark';
            html.setAttribute('data-theme', newTheme);
            save('theme', newTheme);
        });
    }

    // Text size and contrast: a pressed button per choice, '' is the default.
    function displayChoice(option, attribute, key, allowed) {
        const buttons = document.querySelectorAll(`[data-${option}]`);
        const read = button => button.getAttribute(`data-${option}`);
        const show = value => buttons.forEach(button => button.setAttribute('aria-pressed', String(read(button) === value)));
        const saved = load(key);
        show(allowed.includes(saved) ? saved : '');
        buttons.forEach(button => button.addEventListener('click', () => {
            const value = read(button);
            if (value) html.setAttribute(attribute, value);
            else html.removeAttribute(attribute);
            save(key, value);
            show(value);
        }));
    }
    displayChoice('font-size-option', 'data-font-size', 'fontSize', ['large', 'x-large']);
    displayChoice('contrast-option', 'data-contrast', 'contrast', ['high']);

    const viewMenu = document.getElementById('viewMenu');
    const menu = document.getElementById('siteMenu');
    const menuToggle = document.getElementById('menuToggle');

    function setMenu(open) {
        if (!menu || !menuToggle) return;
        menu.classList.toggle('open', open);
        menuToggle.setAttribute('aria-expanded', String(open));
    }
    if (menuToggle) menuToggle.addEventListener('click', () => setMenu(menuToggle.getAttribute('aria-expanded') !== 'true'));

    document.addEventListener('click', event => {
        if (viewMenu && viewMenu.open && !viewMenu.contains(event.target)) viewMenu.open = false;
        if (menu && menu.classList.contains('open') && !event.target.closest('.topbar')) setMenu(false);
    });
    document.addEventListener('keydown', event => {
        if (event.key !== 'Escape') return;
        if (viewMenu && viewMenu.open) {
            viewMenu.open = false;
            viewMenu.querySelector('summary').focus();
        } else if (menu && menu.classList.contains('open')) {
            setMenu(false);
            menuToggle.focus();
        }
    });
})();
