// js/webifc/ifc-merge-resources.js
// Copied from js/ifc/ifc-resource-merge.js (Merger worker protocol 13) on 2026-12-08 for
// IFCScope P19 (one merged IFC). js/ifc/ belongs to the Merger app and is
// never edited from IFCScope: port wanted fixes here by hand.
// Changes: ES module imports/exports instead of importScripts globals.
import './ifc-merge-policy.js'; // sets self.IFC_MERGE_POLICY
import { parseEntity, splitStepAttributes } from './ifc-merge-step-reader.js';
import { rewriteStepRecord } from './ifc-merge-writer.js';
import { normalizeFloatPrecision } from './ifc-merge-common.js';

// Exact-duplicate merging driven by the generated schema policy (js/ifc/ifc-merge-policy.js).
// Shared by Optimizer and Merger through ifc-worker.js; no message handling.
// Depends on worker-scope helpers: parseEntity, splitStepAttributes, normalizeFloatPrecision.
//
// Two records merge when their type, their contents outside references, the
// representatives of everything they reference and their single-owner
// attachments (styles, colour maps, layer or set membership) are identical.
// Representatives are computed bottom-up over the reference graph, so a chain
// such as point list -> polycurve -> profile -> solid merges in one pass.

// Segmented typed column: grows without reallocating a model-sized array.
class SegmentedColumn {
    constructor(Type = Float64Array) { this.Type = Type; this.parts = []; this.length = 0; }
    push(value) {
        const part = Math.floor(this.length / 65536), at = this.length % 65536;
        if (!at) this.parts.push(new this.Type(65536));
        this.parts[part][at] = value; this.length++;
    }
    get(i) { return this.parts[Math.floor(i / 65536)][i % 65536]; }
}

// Bound once: a global lookup per character is very slow in some hosts (Node's vm contexts).
const mergeImul = Math.imul;

// Two independent 32-bit string hashes (FNV-1a and a multiplicative variant).
function mergeHash(text) {
    let a = 0x811c9dc5, b = 0x9747b28c;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        a = mergeImul(a ^ c, 0x01000193);
        b = mergeImul(b ^ c, 0x5bd1e995); b ^= b >>> 15;
    }
    return (a >>> 0).toString(36) + '.' + (b >>> 0).toString(36);
}

/**
 * Canonical form of an attribute list: whitespace outside strings removed,
 * optional float rounding, and every #id replaced by '#'. Returns the text
 * and the referenced ids in order of appearance.
 */
function canonicalMergeContent(content, floatDecimals) {
    const refs = [];
    if (floatDecimals == null) {
        // Single pass: copy unchanged runs as slices, as rewriteStepRecord does.
        const n = content.length;
        let out = '', last = 0, i = 0;
        while (i < n) {
            const c = content.charCodeAt(i);
            if (c === 39) {
                i++;
                while (i < n) { if (content.charCodeAt(i) === 39) { if (content.charCodeAt(i + 1) === 39) { i += 2; continue; } break; } i++; }
                i++; continue;
            }
            if (c === 32 || c === 9 || c === 10 || c === 13) { out += content.substring(last, i); i++; last = i; continue; }
            if (c === 35) {
                let j = i + 1, id = 0, d;
                while (j < n && (d = content.charCodeAt(j)) >= 48 && d <= 57) { id = id * 10 + d - 48; j++; }
                if (j > i + 1) { refs.push(id); out += content.substring(last, i + 1); last = j; }
                i = j; continue;
            }
            i++;
        }
        return { text: last === 0 ? content : out + content.substring(last), refs };
    }
    const segments = content.split(/('(?:[^']|'')*')/);
    for (let i = 0; i < segments.length; i += 2) {
        let s = segments[i].replace(/\s+/g, '');
        if (floatDecimals != null && s.includes('.')) s = normalizeFloatPrecision(s, floatDecimals);
        segments[i] = s.replace(/#(\d+)/g, (m, id) => { refs.push(Number(id)); return '#'; });
    }
    return { text: segments.join(''), refs };
}

/**
 * Creates a merge index for one schema. Returns null when the schema has no policy.
 * options.floatDecimals: round reals before comparing (as the float option does).
 * options.isRemoved(type): records of this type are being stripped; they never merge.
 * Use: visit(raw) for every record of every source, then finish() once.
 */
function createMergeIndex(schemaName, options = {}) {
    const policy = self.IFC_MERGE_POLICY?.[String(schemaName).toUpperCase()];
    if (!policy) return null;
    const floatDecimals = options.floatDecimals ?? null;
    const isRemoved = options.isRemoved || (() => false);
    const inherits = (type, base) => { while (type) { if (type === base) return true; type = policy.parents[type]; } return false; };

    // Per-type rules, resolved once per type code.
    const types = [], typeCodes = new Map(), typeInfo = [];
    const codeOf = type => {
        if (typeCodes.has(type)) return typeCodes.get(type);
        const code = types.length;
        types.push(type); typeCodes.set(type, code);
        typeInfo.push({
            removed: isRemoved(type),
            never: isRemoved(type) || policy.never.some(base => inherits(type, base)),
            // Single-owner inverses this type is the source of: [targetBase, attribute index, kind].
            sources: policy.single.filter(([, source]) => inherits(type, source)).map(([target, , at, kind]) => [target, at, kind]),
            unique: policy.unique[type] || null
        });
        return code;
    };

    const ids = new SegmentedColumn(), codes = new SegmentedColumn(Uint16Array);
    const refStart = new SegmentedColumn(), refs = new SegmentedColumn();
    const keys = []; // shape key per record: verbatim text for short leaves, otherwise hash + length
    const pendingAttachments = []; // [targetId, sourceIndex, targetBase, kind]
    let maxId = 0;

    function visit(raw) {
        const p = parseEntity(raw);
        const index = ids.length, id = Number(p.id), code = codeOf(p.type), info = typeInfo[code];
        ids.push(id); codes.push(code); refStart.push(refs.length);
        if (id > maxId) maxId = id;
        const canonical = canonicalMergeContent(p.content, floatDecimals);
        for (const ref of canonical.refs) refs.push(ref);
        // Short leaves (points, directions, index lists) are compared verbatim.
        keys.push(!canonical.refs.length && canonical.text.length <= 256 ? 'v' + canonical.text : mergeHash(canonical.text) + ':' + canonical.text.length);
        // Stripped attachments (styles when presentation is removed) do not distinguish targets.
        if (info.sources.length && !info.removed) {
            const attrs = splitStepAttributes(p.content);
            for (const [target, at, kind] of info.sources) {
                for (const [, ref] of (attrs[at] || '').matchAll(/#(\d+)/g)) pendingAttachments.push([Number(ref), index, target, kind]);
            }
        }
    }

    function finish() {
        const n = ids.length;
        refStart.push(refs.length);
        const dense = maxId <= n * 4 + 1048576;
        const indexById = dense ? new Int32Array(maxId + 1).fill(-1) : new Map();
        for (let i = 0; i < n; i++) { if (dense) indexById[ids.get(i)] = i; else indexById.set(ids.get(i), i); }
        const indexOf = id => dense ? (id < indexById.length ? indexById[id] : -1) : (indexById.has(id) ? indexById.get(id) : -1);

        // Attachments become part of their target's identity.
        const attachments = new Map(); // target index -> [[source index, kind]]
        for (const [targetId, source, base, kind] of pendingAttachments) {
            const target = indexOf(targetId);
            if (target < 0 || !inherits(types[codes.get(target)], base)) continue;
            if (!attachments.has(target)) attachments.set(target, []);
            attachments.get(target).push([source, kind]);
        }
        pendingAttachments.length = 0;
        const never = i => typeInfo[codes.get(i)].never;
        // A single-value attachment that can itself merge is compared by content;
        // any other attachment (a list owner, or an unmergeable source) by identity.
        const byContent = ([source, kind]) => kind === 's' && !never(source);

        // Resolve every reference to a record index once (-1: missing record).
        const refCount = refs.length, refIndex = new Int32Array(refCount);
        for (let k = 0; k < refCount; k++) refIndex[k] = indexOf(refs.get(k));
        const first = new Float64Array(n + 1);
        for (let i = 0; i <= n; i++) first[i] = refStart.get(i);
        // Content attachments add their other references as dependencies of the target.
        const extraDeps = new Map();
        for (const [target, list] of attachments) for (const attachment of list) {
            if (!byContent(attachment)) continue;
            const source = attachment[0], deps = extraDeps.get(target) || [];
            for (let k = first[source]; k < first[source + 1]; k++) if (refIndex[k] >= 0 && refIndex[k] !== target) deps.push(refIndex[k]);
            extraDeps.set(target, deps);
        }

        const rep = new Int32Array(n).fill(-1), state = new Uint8Array(n);
        let cyclic = 0;
        const classes = new Map();
        // Representative of reference k; 'T' for the attachment target, 'm' for a missing
        // record, null while the referenced record is still open (a reference cycle).
        const refRep = (k, target) => {
            const j = refIndex[k];
            if (j < 0) return 'm' + refs.get(k);
            if (j === target) return 'T';
            return rep[j] < 0 ? null : rep[j];
        };
        // Key of a content attachment, with its reference to the target replaced by 'T'.
        const attachmentKey = (source, target) => {
            let key = codes.get(source) + '|' + keys[source];
            for (let k = first[source]; k < first[source + 1]; k++) {
                const r = refRep(k, target);
                if (r === null) return null;
                key += '|' + r;
            }
            return key;
        };
        const resolve = i => {
            if (never(i)) { rep[i] = i; return; }
            let key = codes.get(i) + '|' + keys[i];
            for (let k = first[i]; k < first[i + 1]; k++) {
                const r = refRep(k, -1);
                // A record in a reference cycle stays unique.
                if (r === null) { rep[i] = i; cyclic++; return; }
                key += '|' + r;
            }
            const list = attachments.get(i);
            if (list) {
                const attached = [];
                for (const a of list) {
                    const part = byContent(a) ? attachmentKey(a[0], i) : 'i' + a[0];
                    if (part === null) { rep[i] = i; cyclic++; return; }
                    attached.push(part);
                }
                key += '@' + attached.sort().join('@');
            }
            if (key.length > 300) key = 'h' + mergeHash(key) + ':' + key.length;
            const existing = classes.get(key);
            if (existing === undefined) { classes.set(key, i); rep[i] = i; } else rep[i] = existing;
        };
        // Iterative depth-first walk: dependencies resolve before their users.
        // Each stack entry is a record and a cursor over its references, then its extra dependencies.
        const stackNode = new Int32Array(n), stackCursor = new Int32Array(n);
        for (let root = 0; root < n; root++) {
            if (state[root]) continue;
            let top = 0;
            stackNode[0] = root; stackCursor[0] = 0; state[root] = 1;
            while (top >= 0) {
                const i = stackNode[top], cursor = stackCursor[top]++;
                const own = first[i + 1] - first[i];
                let j = -2;
                if (cursor < own) j = refIndex[first[i] + cursor];
                else {
                    const extra = extraDeps.get(i);
                    if (extra && cursor - own < extra.length) j = extra[cursor - own];
                }
                if (j === -2) { resolve(i); state[i] = 2; top--; continue; }
                if (j < 0 || state[j]) continue; // missing, finished, or open (cycle: resolve() handles it)
                state[j] = 1; top++; stackNode[top] = j; stackCursor[top] = 0;
            }
        }
        classes.clear();

        const swap = new Map(), mergedByType = new Map();
        for (let i = 0; i < n; i++) if (rep[i] !== i) {
            swap.set(String(ids.get(i)), String(ids.get(rep[i])));
            const type = types[codes.get(i)];
            mergedByType.set(type, (mergedByType.get(type) || 0) + 1);
        }
        return { swap, mergedByType, cyclic };
    }

    /**
     * Removes repeated references from SET and UNIQUE aggregates of one record,
     * which merging can create (two identical items of one representation).
     * Returns the record unchanged when nothing repeats.
     */
    function dedupeUniqueMembers(raw) {
        const p = parseEntity(raw);
        const unique = p && typeCodes.has(p.type) ? typeInfo[typeCodes.get(p.type)].unique : (p && policy.unique[p.type]);
        if (!unique) return raw;
        const attrs = splitStepAttributes(p.content);
        let changed = false;
        for (const at of unique) {
            const value = attrs[at];
            if (!value || value[0] !== '(') continue;
            const items = splitStepAttributes(value.slice(1, -1)), seen = new Set();
            const kept = items.filter(item => !/^#\d+$/.test(item) || (!seen.has(item) && seen.add(item)));
            if (kept.length !== items.length) { attrs[at] = '(' + kept.join(',') + ')'; changed = true; }
        }
        return changed ? `#${p.id}=${p.typeRaw}(${attrs.join(',')});` : raw;
    }

    return { visit, finish, dedupeUniqueMembers };
}

export { createMergeIndex };
