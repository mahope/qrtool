'use strict';

function parseEmail(input) {
    const email = String(input || '').trim().toLowerCase();
    return email.length <= 254 && /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@([a-z0-9-]+\.)+[a-z0-9-]{2,}$/.test(email) ? email : null;
}

module.exports = { parseEmail };
