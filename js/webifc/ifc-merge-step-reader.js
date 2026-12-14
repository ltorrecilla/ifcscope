// js/webifc/ifc-merge-step-reader.js
// Copied from js/ifc/ifc-step-reader.js (Merger worker protocol 13) on 2026-12-08 for
// IFCScope P19 (one merged IFC). js/ifc/ belongs to the Merger app and is
// never edited from IFCScope: port wanted fixes here by hand.
// Changes: ES module imports/exports instead of importScripts globals.

// Shared worker STEP parsing and streaming. No worker session or message routing lives here.
function tokenizeEntities(bodyText) {
    // Index-slicing tokenizer: no per-character string concatenation, so a
    // 300 MB body no longer produces gigabytes of short-lived garbage.
    const entities = [];
    const n = bodyText.length;
    let i = 0, start = 0, inString = false;
    let pieces = null; // only allocated when a /* comment */ splits an entity

    while (i < n) {
        const ch = bodyText[i];

        if (inString) {
            if (ch === "'") {
                if (bodyText[i + 1] === "'") { i += 2; continue; } // '' escape
                inString = false;
            }
            i++; continue;
        }

        if (ch === '/' && bodyText[i + 1] === '*') {
            const seg = bodyText.substring(start, i);
            if (seg) (pieces || (pieces = [])).push(seg);
            const end = bodyText.indexOf('*/', i + 2);
            i = end === -1 ? n : end + 2;
            start = i;
            continue;
        }
        if (ch === "'") { inString = true; i++; continue; }
        if (ch === ';') {
            i++;
            let t = bodyText.substring(start, i);
            if (pieces) { pieces.push(t); t = pieces.join(''); pieces = null; }
            t = t.trim();
            if (t) entities.push(t);
            start = i;
            continue;
        }
        i++;
    }
    let tail = bodyText.substring(start);
    if (pieces) { pieces.push(tail); tail = pieces.join(''); }
    tail = tail.trim();
    if (tail) entities.push(tail);
    return entities;
}

// Extracts id, type and the outer-paren content of a single entity string.
function parseEntity(raw) {
    const m = raw.match(/^#(\d+)\s*=\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
    if (!m) return null;
    const open = m.index + m[0].length - 1; // index of the opening '('
    const close = raw.lastIndexOf(')');
    if (close <= open) return null;
    return {
        id: m[1],
        typeRaw: m[2],
        type: m[2].toUpperCase(),
        content: raw.substring(open + 1, close)
    };
}

// --- Helper Functions ---
// Length unit factors relative to metre.
const UNIT_TO_METER = { METER: 1, MILLIMETER: 0.001, CENTIMETER: 0.01, FOOT: 0.3048, INCH: 0.0254 };

// Resolves the project length unit via IFCUNITASSIGNMENT (authoritative),
// then falls back to pattern heuristics. A stray IFCSIUNIT .METRE. used by
// a conversion unit can no longer misreport a millimetre file as metres.
function getLengthUnit(ifcData) {
    const info = getProjectUnits(ifcData);
    return info.length ? info.length.name : 'UNKNOWN';
}

// Resolve UnitsInContext, not whichever assignment happens to occur first.
// Conversion factors are evaluated through IfcMeasureWithUnit, including SI prefixes.
function getProjectUnits(ifcData) {
    const byId = new Map();
    let project = null;
    for (const raw of tokenizeEntities(ifcData)) {
        const p = parseEntity(raw);
        if (!p) continue;
        byId.set(p.id, p);
        if (p.type === 'IFCPROJECT') {
            if (project) throw new Error('Multiple IFCPROJECT roots are not supported.');
            project = p;
        }
    }
    const prefixes = { EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 10, DECI: 0.1, CENTI: 0.01, MILLI: 0.001, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18 };
    function resolve(ref, seen = new Set()) {
        const id = (ref || '').replace(/^#/, '');
        if (seen.has(id)) return null;
        seen.add(id);
        const p = byId.get(id);
        if (!p) return null;
        const a = splitStepAttributes(p.content);
        const kind = { '.LENGTHUNIT.': 'length', '.AREAUNIT.': 'area', '.VOLUMEUNIT.': 'volume' }[a[1]?.toUpperCase()];
        if (!kind) return null;
        if (p.type === 'IFCSIUNIT') {
            const base = { length: '.METRE.', area: '.SQUARE_METRE.', volume: '.CUBIC_METRE.' }[kind];
            if (a[3]?.toUpperCase() !== base) return null;
            const prefix = a[2]?.toUpperCase();
            const pf = prefix === '$' ? 1 : prefixes[prefix?.replace(/\./g, '')];
            if (!pf) return null;
            const power = { length: 1, area: 2, volume: 3 }[kind];
            const factor = pf ** power;
            const name = kind === 'length' ? Object.keys(UNIT_TO_METER).find(k => UNIT_TO_METER[k] === factor) || `${prefix}METRE` : kind.toUpperCase();
            return { kind, factor, name, id };
        }
        if (p.type === 'IFCCONVERSIONBASEDUNIT') {
            const m = byId.get(a[3]?.replace(/^#/, ''));
            if (!m || m.type !== 'IFCMEASUREWITHUNIT') return null;
            const ma = splitStepAttributes(m.content);
            const base = resolve(ma[1], seen);
            const num = ma[0]?.match(/\(\s*([^()]*)\s*\)$/);
            const factor = Number(num ? num[1] : ma[0]) * (base?.factor || 0);
            if (!base || base.kind !== kind || !Number.isFinite(factor) || factor <= 0) return null;
            return { kind, factor, name: (a[2] || '').replace(/^'|'$/g, '').toUpperCase(), id };
        }
        return null;
    }
    const result = {};
    if (!project) return result;
    const pa = splitStepAttributes(project.content);
    const assignment = byId.get(pa[8]?.replace(/^#/, ''));
    if (!assignment || assignment.type !== 'IFCUNITASSIGNMENT') return result;
    for (const ref of assignment.content.match(/#\d+/g) || []) {
        const unit = resolve(ref);
        if (unit) {
            if (result[unit.kind]) throw new Error(`Duplicate project ${unit.kind} units.`);
            result[unit.kind] = unit;
        }
    }
    return result;
}

// Split STEP attributes on top-level commas only (quote- and depth-aware).
function splitStepAttributes(attrString) {
    const result = [];
    let start = 0;
    let inQuotes = false;
    let depth = 0;

    for (let i = 0; i < attrString.length; i++) {
        const char = attrString[i];

        if (char === "'") {
            // toggle, but treat '' as an escaped literal quote
            if (inQuotes && attrString[i + 1] === "'") { i++; continue; }
            inQuotes = !inQuotes;
        } else if (!inQuotes && char === '(') {
            depth++;
        } else if (!inQuotes && char === ')') {
            if (depth > 0) depth--;
        } else if (char === ',' && !inQuotes && depth === 0) {
            result.push(attrString.slice(start, i).trim());
            start = i + 1;
        }
    }

    result.push(attrString.slice(start).trim());
    return result;
}

// Rounds a decimal literal to `decimals` places. Leaves the value untouched
// if rounding would collapse a non-zero number to zero (e.g. context
// precision 0.00001 at 4 dp), which would break viewers.
class StepTokenizer {
    constructor() {
        this.inString = false;
        this.inComment = false;
        this.pendingQuote = false; // chunk ended on a quote while inside a string
        this.carryChar = '';       // trailing '/' or '*' held back so a split '/*' or '*/' is not missed
        this.parts = [];           // pieces of the entity currently being assembled
    }
    // Feeds one chunk. Calls onEntity(raw) per complete entity; if it returns true,
    // scanning stops and the index just past that entity's ';' is returned (else -1).
    feed(text, onEntity) {
        const carryLength = this.carryChar.length;
        if (this.carryChar) { text = this.carryChar + text; this.carryChar = ''; }
        const n = text.length;
        let i = 0, start = 0, commentClosedAt = -1;
        if (this.pendingQuote) {
            this.pendingQuote = false;
            if (text[0] === "'") { i = 1; } else { this.inString = false; }
        }
        while (i < n) {
            const ch = text[i];
            if (this.inComment) {
                const e = text.indexOf('*/', i);
                if (e === -1) { start = n; i = n; break; }
                this.inComment = false; i = e + 2; start = i; commentClosedAt = i; continue;
            }
            if (this.inString) {
                if (ch === "'") {
                    if (i + 1 >= n) { this.pendingQuote = true; i++; continue; }
                    if (text[i + 1] === "'") { i += 2; continue; }
                    this.inString = false;
                }
                i++; continue;
            }
            if (ch === '/' && text[i + 1] === '*') {
                const seg = text.substring(start, i);
                if (seg) this.parts.push(seg);
                const e = text.indexOf('*/', i + 2);
                if (e === -1) { this.inComment = true; start = n; i = n; break; }
                i = e + 2; start = i; commentClosedAt = i; continue;
            }
            if (ch === "'") { this.inString = true; i++; continue; }
            if (ch === ';') {
                i++;
                let t = text.substring(start, i);
                if (this.parts.length) { this.parts.push(t); t = this.parts.join(''); this.parts.length = 0; }
                t = t.trim();
                start = i;
                if (t && onEntity(t) === true) return i - carryLength;
                continue;
            }
            i++;
        }
        // Hold back a trailing char that might be half of a split '/*' or '*/'.
        let end = n;
        if (n > 0) {
            const last = text[n - 1];
            if (this.inComment && last === '*') {
                this.carryChar = '*'; // comment text is discarded anyway
            } else if (!this.inComment && !this.inString && last === '/' && commentClosedAt !== n) {
                this.carryChar = '/'; end = n - 1;
            }
        }
        const rest = text.substring(start, end);
        if (rest) this.parts.push(rest);
        return -1;
    }
    flush() {
        if (this.carryChar) { this.parts.push(this.carryChar); this.carryChar = ''; }
        const t = this.parts.join('').trim(); this.parts.length = 0; return t;
    }
}

async function streamStepFile(file, opts = {}) {
    const collect = !!opts.collectEntities;
    const onProgress = opts.onProgress || null;
    const progressEvery = opts.progressEvery || 32 * 1048576;
    // 8 MB slices: far fewer decoder/tokenizer round-trips than file.stream()'s 64 KB chunks.
    const SLICE = 8 * 1048576;
    let sliceOff = 0;
    const reader = { read: async () => {
        if (sliceOff >= file.size) return { done: true, value: undefined };
        const buf = await file.slice(sliceOff, sliceOff + SLICE).arrayBuffer();
        sliceOff += SLICE;
        return { done: sliceOff >= file.size, value: new Uint8Array(buf) };
    } };
    const fileName = opts.name || file.name || 'file';
    // Encoding sniff on the first bytes: STEP is ASCII/UTF-8, but re-saved files
    // occasionally carry a UTF-16 BOM; decoding those as UTF-8 hides "DATA;".
    const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
    let encoding = 'utf-8';
    if (head.length >= 2 && head[0] === 0xFF && head[1] === 0xFE) encoding = 'utf-16le';
    else if (head.length >= 2 && head[0] === 0xFE && head[1] === 0xFF) encoding = 'utf-16be';
    else if (head.length >= 4 && head[0] !== 0 && head[1] === 0 && head[2] !== 0 && head[3] === 0) encoding = 'utf-16le';
    const decoder = new TextDecoder(encoding);
    const UNIT_TYPES = new Set(['IFCPROJECT', 'IFCUNITASSIGNMENT', 'IFCSIUNIT', 'IFCCONVERSIONBASEDUNIT', 'IFCMEASUREWITHUNIT']);

    let phase = 0; // 0 = header, 1 = data, 2 = footer
    let header = '', footer = '';
    const entities = collect ? [] : null;
    const ids = opts.collectIds ? [] : null;
    const firstOfType = {};
    const unitParts = [];
    let batch = opts.onBatch ? [] : null;
    let entityCount = 0;
    let maxId = 0;
    let bytesDone = 0, nextProgress = progressEvery;
    const tok = new StepTokenizer();
    const headerTok = new StepTokenizer();

    const consumeEntity = (raw) => {
        if (/^ENDSEC\s*;$/i.test(raw)) return true;
        if (raw.charCodeAt(0) !== 35) throw new Error(`"${fileName}" contains an invalid DATA record.`);
        let valid = false;
        // Hand-rolled "#id = TYPE" parse: ~3x faster than a regex on multi-million-entity files.
        if (raw.charCodeAt(0) === 35) {
            const n = raw.length;
            let i = 1, id = 0, c;
            while (i < n && (c = raw.charCodeAt(i)) >= 48 && c <= 57) { id = id * 10 + (c - 48); i++; }
            while (i < n && raw.charCodeAt(i) <= 32) i++;
            if (raw.charCodeAt(i) === 61) {
                i++;
                while (i < n && raw.charCodeAt(i) <= 32) i++;
                const ts = i;
                while (i < n && ((c = raw.charCodeAt(i)) >= 65 && c <= 90 || c >= 97 && c <= 122 || c >= 48 && c <= 57 || c === 95)) i++;
                if (i > ts) {
                    let open = i;
                    while (open < n && raw.charCodeAt(open) <= 32) open++;
                    let close = n - 2;
                    while (close > open && raw.charCodeAt(close) <= 32) close--;
                    if (raw[open] !== '(' || raw[close] !== ')' || raw[n - 1] !== ';') throw new Error(`"${fileName}" contains a malformed entity #${id}.`);
                    if (!Number.isSafeInteger(id) || id <= 0) throw new Error(`"${fileName}" has an invalid entity identifier.`);
                    if (id > maxId) maxId = id;
                    if (ids) ids.push(id);
                    const type = raw.substring(ts, i).toUpperCase();
                    if (type === 'IFCPROJECT' && firstOfType[type] !== undefined) throw new Error(`"${fileName}" has multiple IFCPROJECT roots.`);
                    if (firstOfType[type] === undefined) firstOfType[type] = String(id);
                    if (UNIT_TYPES.has(type)) unitParts.push(raw);
                    if (opts.onEntity) opts.onEntity(raw, type);
                    valid = true;
                }
            }
        }
        if (!valid) throw new Error(`"${fileName}" contains an unsupported or malformed DATA record.`);
        entityCount++;
        if (batch) batch.push(raw);
        if (entities) entities.push(raw);
        return false;
    };

    while (true) {
        const { done, value } = await reader.read();
        let text = value ? decoder.decode(value, { stream: !done }) : decoder.decode();
        if (value) bytesDone += value.byteLength;
        if (onProgress && bytesDone >= nextProgress) { onProgress(bytesDone, file.size); nextProgress += progressEvery; }

        if (phase === 0) {
            const di = headerTok.feed(text, raw => {
                if (/^DATA\s*;$/i.test(raw)) return true;
                header += raw + '\n';
                return false;
            });
            if (di === -1) {
                if (done || header.length > 8 * 1048576) break; // no STEP header in the first 8 MB: bail out
                continue;
            }
            text = text.substring(di);
            phase = 1;
        }
        if (phase === 1) {
            const stopAt = tok.feed(text, consumeEntity);
            if (stopAt !== -1) { phase = 2; footer = 'ENDSEC;' + text.substring(stopAt); }
        } else if (phase === 2) {
            footer += text;
        }
        if (batch && batch.length) {
            const records = batch;
            batch = [];
            await opts.onBatch(records);
        }
        if (done) break;
    }
    if (phase === 1) {
        throw new Error(`"${fileName}" has an unterminated DATA section.`);
    }
    if (phase === 0) {
        throw new Error(`"${fileName}" has no DATA section.`);
    }
    const headerRecords = tokenizeEntities(header);
    if (!/^ISO-10303-21\s*;$/i.test(headerRecords[0] || '') || !/^HEADER\s*;$/i.test(headerRecords[1] || '') || !/^ENDSEC\s*;$/i.test(headerRecords.at(-1) || '')) {
        throw new Error(`"${fileName}" has an invalid STEP header.`);
    }
    const footerRecords = tokenizeEntities(footer);
    if (footerRecords.length !== 2 || !/^ENDSEC\s*;$/i.test(footerRecords[0]) || !/^END-ISO-10303-21\s*;$/i.test(footerRecords[1])) {
        throw new Error(`"${fileName}" has an invalid STEP footer.`);
    }
    footer = 'ENDSEC;\nEND-ISO-10303-21;\n';
    return { header, footer, entities, ids, maxId, firstOfType, entityCount, unitText: unitParts.join('\n') };
}

function newIfcGuid() {
    const chars = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$";
    const bytes = new Uint8Array(16);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
        crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // UUID v4
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    let big = 0n;
    for (let i = 0; i < 16; i++) big = (big << 8n) | BigInt(bytes[i]);
    const out = new Array(22);
    for (let i = 21; i >= 1; i--) { out[i] = chars[Number(big & 63n)]; big >>= 6n; }
    out[0] = chars[Number(big & 3n)];
    return out.join('');
}

// Collision-only GlobalId repair, anchored to the full IfcRoot signature:
//   attrs[0]  quoted 22-char GUID-alphabet string  (GlobalId)
//   attrs[1]  '#ref'                               (OwnerHistory)
//   attrs[2]  '$' or quoted string                 (Name)
//   attrs[3]  '$' or quoted string                 (Description)
// Non-rooted entities whose first attribute happens to be a 22-char name
// (IfcPropertySingleValue has a typed value in slot 2, IfcMaterial has '$'
// in slot 1) can never match, so their data is never rewritten. The
// GlobalId is rebuilt positionally via attrs[0], not string replacement.
// applyFix=false only reports duplicates without modifying anything.
// Returns an array of { type, id, oldGuid, newGuid|null } records.
function getSchema(ifcData) {
    const record = tokenizeEntities(ifcData).find(raw => /^FILE_SCHEMA\s*\(/i.test(raw));
    const m = record && record.match(/^FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i);
    return m ? m[1].toUpperCase() : "UNKNOWN";
}

export { tokenizeEntities, parseEntity, UNIT_TO_METER, getLengthUnit, getProjectUnits, splitStepAttributes, StepTokenizer, streamStepFile, newIfcGuid, getSchema };
