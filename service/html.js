'use strict';

const ENTITIES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

class Html {
    constructor(value) { this.value = value; }
    toString() { return this.value; }
}

function render(value) {
    if (value instanceof Html) return value.value;
    if (Array.isArray(value)) return value.map(render).join('');
    if (value === null || value === undefined || value === false) return '';
    return String(value).replace(/[&<>"']/g, char => ENTITIES[char]);
}

// Everything put into the template is escaped unless it came from html`` itself.
function html(strings, ...values) {
    return new Html(strings.reduce((out, part, i) => out + part + (i < values.length ? render(values[i]) : ''), ''));
}

module.exports = { html, raw: value => new Html(value) };
