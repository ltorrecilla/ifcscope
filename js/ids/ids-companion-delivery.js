/* Lossless companion state and bounded, stored ZIP interchange. Packages use
 * fixed entry names; no archive path is ever written to the filesystem. */
(function (root) {
    'use strict';
    const encode = value => new TextEncoder().encode(value);
    const decode = bytes => new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const limit = 16 * 1024 * 1024;
    const clone = value => JSON.parse(JSON.stringify(value));
    function validate(document) {
        const result = root.IDSQCheckContract.validate(document);
        if (result.length) throw new Error(result.map(d => d.message).join('; '));
        return document;
    }
    function fingerprint(document) {
        const copy = clone(document); delete copy.revision;
        return JSON.stringify(copy);
    }
    function publish(document, published) {
        const copy = clone(validate(document));
        const content = fingerprint(copy);
        copy.revision = published ? published.revision + (published.content === content ? 0 : 1) : 1;
        validate(copy);
        return { document: copy, published: { content, revision: copy.revision } };
    }
    function crc(bytes) {
        let value = 0xffffffff;
        for (const byte of bytes) {
            value ^= byte;
            for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
        }
        return (value ^ 0xffffffff) >>> 0;
    }
    function zip(entries) {
        const chunks = [], directory = []; let offset = 0, total = 0;
        for (const [name, bytes] of Object.entries(entries)) {
            total += bytes.length;
            if (total > limit) throw new Error('Companion package exceeds 16 MiB.');
            const filename = encode(name), header = new Uint8Array(30 + filename.length), view = new DataView(header.buffer);
            view.setUint32(0, 0x04034b50, true); view.setUint16(4, 20, true);
            view.setUint32(14, crc(bytes), true); view.setUint32(18, bytes.length, true); view.setUint32(22, bytes.length, true);
            view.setUint16(26, filename.length, true); header.set(filename, 30);
            const central = new Uint8Array(46 + filename.length), cv = new DataView(central.buffer);
            cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
            cv.setUint32(16, crc(bytes), true); cv.setUint32(20, bytes.length, true); cv.setUint32(24, bytes.length, true);
            cv.setUint16(28, filename.length, true); cv.setUint32(42, offset, true); central.set(filename, 46);
            chunks.push(header, bytes); directory.push(central); offset += header.length + bytes.length;
        }
        const size = directory.reduce((n, bytes) => n + bytes.length, 0), end = new Uint8Array(22), ev = new DataView(end.buffer);
        ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, directory.length, true); ev.setUint16(10, directory.length, true);
        ev.setUint32(12, size, true); ev.setUint32(16, offset, true);
        const output = new Uint8Array(offset + size + 22); let cursor = 0;
        for (const bytes of [...chunks, ...directory, end]) { output.set(bytes, cursor); cursor += bytes.length; }
        return output;
    }
    function unzip(bytes) {
        if (bytes.length > limit + 1024 || bytes.length < 22) throw new Error('Invalid companion package size.');
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), entries = {}, positions = {};
        let offset = 0;
        while (offset + 30 <= bytes.length && view.getUint32(offset, true) === 0x04034b50) {
            if (view.getUint16(offset + 6, true) || view.getUint16(offset + 8, true)) throw new Error('Use the stored ZIP package exported by IDS Builder.');
            const size = view.getUint32(offset + 18, true), length = view.getUint16(offset + 26, true), extra = view.getUint16(offset + 28, true);
            const start = offset + 30 + length + extra, end = start + size;
            const name = decode(bytes.subarray(offset + 30, offset + 30 + length));
            if (!['requirements.ids', 'companion.qcheck.json'].includes(name) || Object.hasOwn(entries, name) || end > bytes.length || size !== view.getUint32(offset + 22, true)) throw new Error('Invalid companion package entry.');
            const data = bytes.slice(start, end);
            if (crc(data) !== view.getUint32(offset + 14, true)) throw new Error('Companion package checksum mismatch.');
            entries[name] = data; positions[name] = offset; offset = end;
        }
        if (Object.keys(entries).length !== 2 || view.getUint32(bytes.length - 22, true) !== 0x06054b50 || view.getUint32(bytes.length - 6, true) !== offset) throw new Error('Incomplete companion package.');
        const start = offset, names = new Set();
        // Validate the directory as well as local headers. Different ZIP readers
        // must not see different entries or accept damaged publication metadata.
        while (offset + 46 <= bytes.length - 22 && view.getUint32(offset,true) === 0x02014b50) {
            const length = view.getUint16(offset+28,true), extra = view.getUint16(offset+30,true), comment = view.getUint16(offset+32,true);
            const end = offset+46+length+extra+comment, name = decode(bytes.subarray(offset+46,offset+46+length)), data = entries[name];
            if (!data || names.has(name) || end > bytes.length-22 || view.getUint16(offset+8,true) || view.getUint16(offset+10,true) || view.getUint32(offset+16,true) !== crc(data) || view.getUint32(offset+20,true) !== data.length || view.getUint32(offset+24,true) !== data.length || view.getUint32(offset+42,true) !== positions[name]) throw new Error('Invalid companion package directory.');
            names.add(name); offset = end;
        }
        if (names.size !== 2 || offset !== bytes.length-22 || view.getUint16(offset+4,true) || view.getUint16(offset+6,true) || view.getUint16(offset+8,true) !== 2 || view.getUint16(offset+10,true) !== 2 || view.getUint32(offset+12,true) !== offset-start || view.getUint16(offset+20,true)) throw new Error('Invalid companion package footer.');
        return { idsBytes: entries['requirements.ids'], companion: validate(JSON.parse(decode(entries['companion.qcheck.json']))) };
    }
    root.IDSCompanionDelivery = { validate, fingerprint, publish, zip, unzip, encode, decode };
    if (typeof module !== 'undefined') module.exports = root.IDSCompanionDelivery;
})(globalThis);
