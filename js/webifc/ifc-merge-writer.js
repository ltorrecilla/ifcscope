// js/webifc/ifc-merge-writer.js
// Copied from js/ifc/ifc-output-writer.js (Merger worker protocol 13) on 2026-12-08 for
// IFCScope P19 (one merged IFC). js/ifc/ belongs to the Merger app and is
// never edited from IFCScope: port wanted fixes here by hand.
// Changes: ES module imports/exports instead of importScripts globals.
import { streamStepFile } from './ifc-merge-step-reader.js';
import { wlog } from './ifc-merge-common.js';

// Final Optimizer output pass: sequential renumbering and compact formatting.
// Shared by the generic worker (loaded through importScripts); no message handling.
// Depends on streamStepFile and wlog from the worker scope.

/**
 * Rewrites one DATA record. Strings are copied verbatim; outside them,
 * `compact` drops whitespace and redundant fraction zeros of reals, and
 * `mapId` (optional) replaces every #id, including the record's own.
 * Returns the rewritten record; the numeric value of every token is unchanged.
 */
function rewriteStepRecord(raw, mapId, compact) {
    // Unchanged runs are copied as slices: `last` marks the start of the
    // pending run, and only a change flushes it. Records without changes
    // return the original string.
    const n = raw.length;
    let out = '', last = 0, i = 0, prev = 0; // prev: last significant char code outside strings
    const isDigit = k => k >= 48 && k <= 57;
    while (i < n) {
        const c = raw.charCodeAt(i);
        if (c === 39) { // quoted string, '' is an escaped quote
            i++;
            while (i < n) {
                if (raw.charCodeAt(i) === 39) { if (raw.charCodeAt(i + 1) === 39) { i += 2; continue; } break; }
                i++;
            }
            i++; prev = 39; continue;
        }
        if (c === 34) { // binary literal "..."
            const j = raw.indexOf('"', i + 1);
            i = j < 0 ? n : j + 1; prev = 34; continue;
        }
        if (c === 32 || c === 9 || c === 10 || c === 13) {
            if (compact) { out += raw.substring(last, i); while (i < n && /[ \t\r\n]/.test(raw[i])) i++; last = i; }
            else i++;
            continue;
        }
        if (c === 35) { // #id reference or record id
            let j = i + 1, id = 0, d;
            while (j < n && (d = raw.charCodeAt(j)) >= 48 && d <= 57) { id = id * 10 + d - 48; j++; }
            if (mapId && j > i + 1) { out += raw.substring(last, i + 1) + mapId(id); last = j; }
            i = j; prev = 48; continue;
        }
        if (c === 46) { // .ENUM. or .T./.F.: skip through the closing dot
            const j = raw.indexOf('.', i + 1);
            i = j < 0 ? n : j + 1; prev = 46; continue;
        }
        // A number token starts after a delimiter, never inside a keyword such as IFCSIUNIT or TYPE2D.
        const startsNumber = isDigit(c) || ((c === 45 || c === 43) && isDigit(raw.charCodeAt(i + 1)));
        if (startsNumber && (prev === 0 || prev === 40 || prev === 44 || prev === 61)) {
            let j = i + 1;
            while (j < n && isDigit(raw.charCodeAt(j))) j++;
            if (raw.charCodeAt(j) === 46) {
                const dot = j++;
                while (j < n && isDigit(raw.charCodeAt(j))) j++;
                if (compact) {
                    let keep = j;
                    while (keep > dot + 1 && raw.charCodeAt(keep - 1) === 48) keep--;
                    if (keep < j) { out += raw.substring(last, keep); last = j; }
                }
                const e = raw.charCodeAt(j);
                if (e === 69 || e === 101) {
                    j++;
                    if (raw.charCodeAt(j) === 43 || raw.charCodeAt(j) === 45) j++;
                    while (j < n && isDigit(raw.charCodeAt(j))) j++;
                }
            }
            i = j; prev = 48; continue;
        }
        prev = c; i++;
    }
    return last === 0 ? raw : out + raw.substring(last);
}

/**
 * Prepares the per-record rewrite for one output. `ids` lists every record id
 * the output will contain (needed only for renumbering).
 * options.optRenumber: ids become 1..n in ascending order of the old ids, so no
 * id gets longer and records keep their position in the file. References to
 * ids that no record defines stay unresolved, with fresh ids above n.
 * options.optCompactFormat: see rewriteStepRecord.
 * Returns null when neither option is set, else { rewrite(raw), report() }.
 */
function createOutputRewriter(options, ids) {
    const renumber = !!options.optRenumber, compact = !!options.optCompactFormat;
    if (!renumber && !compact) return null;
    let mapId = null, dangling = 0, records = 0, before = 0, after = 0;
    const count = renumber ? ids.length : 0;
    if (renumber) {
        const sorted = Float64Array.from(ids).sort(), extra = new Map();
        let next = sorted.length;
        const maxId = sorted.length ? sorted[sorted.length - 1] : 0;
        // A dense array is cheaper while ids are not far sparser than records.
        const dense = maxId <= sorted.length * 4 + 1048576;
        const table = dense ? new Int32Array(maxId + 1) : new Map();
        sorted.forEach((id, i) => { if (dense) table[id] = i + 1; else table.set(id, i + 1); });
        mapId = id => {
            const mapped = dense ? (id < table.length ? table[id] : 0) : (table.get(id) || 0);
            if (mapped) return mapped;
            if (!extra.has(id)) { extra.set(id, ++next); dangling++; }
            return extra.get(id);
        };
    }
    return {
        rewrite(raw) {
            const line = rewriteStepRecord(raw, mapId, compact);
            records++; before += raw.length; after += line.length;
            return line;
        },
        report() {
            if (renumber) wlog(`Renumbered ${count.toLocaleString()} entities to #1-#${count}.`);
            if (dangling) wlog(`⚠ ${dangling} reference(s) point to entities missing from the source; they remain unresolved with new ids above #${count}.`, true);
            if (compact) wlog(`Compact formatting: removed ~${(before - after).toLocaleString()} characters from ${records.toLocaleString()} entity records.`);
        }
    };
}

/**
 * Streams `source` (a complete STEP Blob) and returns a new Blob made of
 * `headerPart`, the rewritten DATA records and the footer (see createOutputRewriter).
 * `knownIds` (optional) lists every record id in `source`; without it the ids are
 * collected by an extra scan. Returns `source` itself when neither option is set.
 */
async function rewriteOptimizerOutput(source, options, headerPart, knownIds) {
    if (!options.optRenumber && !options.optCompactFormat) return source;
    const ids = options.optRenumber ? knownIds || (await streamStepFile(source, { collectEntities: false, collectIds: true, name: 'optimized output' })).ids : [];
    const rewriter = createOutputRewriter(options, ids);
    const parts = [headerPart];
    const meta = await streamStepFile(source, { collectEntities: false, name: 'optimized output', onBatch: batch => {
        // One string per batch: a Blob of millions of small strings is far slower.
        parts.push(new Blob([batch.map(rewriter.rewrite).join('\n') + '\n']));
    } });
    parts.push(new Blob([meta.footer]));
    rewriter.report();
    return new Blob(parts, { type: 'application/x-step' });
}

export { rewriteStepRecord, createOutputRewriter, rewriteOptimizerOutput };
