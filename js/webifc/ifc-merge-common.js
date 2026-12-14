// js/webifc/ifc-merge-common.js
// Copied from js/ifc/ifc-worker.js (Merger worker protocol 13) on 2026-12-08 for
// IFCScope P19 (one merged IFC). js/ifc/ belongs to the Merger app and is
// never edited from IFCScope: port wanted fixes here by hand.
// Changes: ES module imports/exports instead of importScripts globals.
// Role: worker utilities shared by ifc-merge.worker.js and its helpers
// (logging, float rounding, #id mapping, entity Blobs, scratch storage).
// Moved here unchanged so the helpers do not import the worker entry.

// Round numeric tokens during optional float normalization.
function roundFloatSafe(match, decimals) {
    const dotIdx = match.indexOf('.');
    if (match.length - dotIdx - 1 <= decimals) return match;
    const v = parseFloat(match);
    const r = v.toFixed(decimals);
    if (v !== 0 && parseFloat(r) === 0) return match;
    return r;
}

// Applies fn to every #id reference OUTSIDE single-quoted STEP strings.
// Prevents names like 'Level #1' from being rewritten as ids.
function mapRefsOutsideStrings(str, fn) {
    if (!str.includes("'")) return str.replace(/#(\d+)\b/g, fn);
    const seg = str.split(/('(?:[^']|'')*')/);
    for (let i = 0; i < seg.length; i += 2) seg[i] = seg[i].replace(/#(\d+)\b/g, fn);
    return seg.join('');
}

// --- Float Precision Normalization ---
// Safely normalizes floats only outside of single-quoted IFC string literals.
function normalizeFloatPrecision(str, decimals) {
    // Split on single-quoted strings so we never touch IFC string values
    const segments = str.split(/('(?:[^']|'')*')/);
    for (let i = 0; i < segments.length; i += 2) {
        // Even-indexed segments are outside quotes
        segments[i] = segments[i].replace(/(-?\d+\.\d+)/g, (match) => roundFloatSafe(match, decimals));
    }
    return segments.join('');
}

function wlog(msg, warn) { self.postMessage({ type: 'log', msg, warn: !!warn }); }

// Immutable UTF-8 chunks avoid a joined source-sized string and ArrayBuffer.
function entityBlob(entities) {
    const chunks = [];
    let strings = [], chars = 0;
    const limit = 1024 * 1024;
    const flush = () => {
        if (strings.length) chunks.push(new Blob([strings.join('')]));
        strings = []; chars = 0;
    };
    for (const raw of entities) {
        if (!raw) continue;
        for (let start = 0; start < raw.length;) {
            let end = Math.min(raw.length, start + limit);
            // Do not split a UTF-16 surrogate pair before Blob's UTF-8 encoding.
            if (end < raw.length && raw.charCodeAt(end - 1) >= 0xD800 && raw.charCodeAt(end - 1) <= 0xDBFF) end--;
            const part = raw.slice(start, end);
            strings.push(part); chars += part.length; start = end;
            if (chars >= limit) flush();
        }
        strings.push('\0'); chars++;
        if (chars >= limit) flush();
    }
    flush();
    return new Blob(chunks);
}

async function* blobEntityBatches(blob) {
    const decoder = new TextDecoder();
    const pieces = [];
    const chunkSize = 4 * 1048576;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
        const text = decoder.decode(await blob.slice(offset, offset + chunkSize).arrayBuffer(), { stream: offset + chunkSize < blob.size });
        let start = 0, end;
        const batch = [];
        while ((end = text.indexOf('\0', start)) !== -1) {
            const part = text.slice(start, end);
            let raw = part;
            if (pieces.length) { pieces.push(part); raw = pieces.join(''); pieces.length = 0; }
            if (raw) batch.push(raw);
            start = end + 1;
        }
        if (start < text.length) pieces.push(text.slice(start));
        if (batch.length) yield batch;
    }
    if (pieces.length) yield [pieces.join('')];
}

async function* blobEntities(blob) {
    for await (const batch of blobEntityBatches(blob)) yield* batch;
}

// ---------- Scratch storage: OPFS when available (disk-backed), memory otherwise ----------
class ScratchStore {
    // useDisk=false keeps everything in worker memory (fast path for small/medium jobs).
    static async create(useDisk) {
        const s = new ScratchStore();
        try {
            if (useDisk && typeof navigator !== 'undefined' && navigator.storage && navigator.storage.getDirectory) {
                const root = await navigator.storage.getDirectory();
                s.dir = await root.getDirectoryHandle('liteaeco-merge', { create: true });
                s.prefix = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6) + '_';
                // Probe sync access (some browsers/contexts lack it).
                const fh = await s.dir.getFileHandle(s.prefix + 'probe', { create: true });
                const h = await fh.createSyncAccessHandle(); h.close();
                await s.dir.removeEntry(s.prefix + 'probe');
                s.kind = 'opfs';
            }
        } catch (e) {
            if (s.dir && s.prefix) {
                try { await s.dir.removeEntry(s.prefix + 'probe'); } catch (_) { }
            }
            s.dir = null;
        }
        if (!s.dir) { s.kind = 'memory'; s.mem = new Map(); }
        return s;
    }
    // Store immutable UTF-8 Blobs; write disk storage in bounded slices.
    async put(key, value) {
        return this._write(key, value, false);
    }
    async append(key, value) {
        return this._write(key, value, true);
    }
    async _write(key, value, append) {
        const blob = value instanceof Blob ? value : Array.isArray(value) ? entityBlob(value) : new Blob([value]);
        if (this.kind === 'memory') {
            if (!append) this.mem.set(key, []);
            this.mem.get(key).push(blob);
            return;
        }
        const fh = await this.dir.getFileHandle(this.prefix + key, { create: true });
        const h = await fh.createSyncAccessHandle();
        try {
            const base = append ? h.getSize() : 0;
            if (!append) h.truncate(0);
            for (let at = 0; at < blob.size; at += 4 * 1048576) {
                const bytes = new Uint8Array(await blob.slice(at, at + 4 * 1048576).arrayBuffer());
                let written = 0;
                while (written < bytes.length) {
                    const n = h.write(bytes.subarray(written), { at: base + at + written });
                    if (!n) throw new Error('Scratch storage write made no progress.');
                    written += n;
                }
            }
            h.flush();
        } finally { h.close(); }
    }
    // Decode bounded record batches without loading an entire source.
    async *batches(key) {
        if (this.kind === 'memory') {
            yield* blobEntityBatches(new Blob(this.mem.get(key)));
            return;
        }
        const fh = await this.dir.getFileHandle(this.prefix + key);
        yield* blobEntityBatches(await fh.getFile());
    }
    async remove(key) {
        if (this.kind === 'memory') this.mem.delete(key);
        else await this.dir.removeEntry(this.prefix + key);
    }
    async cleanup() {
        if (this.kind === 'memory') { this.mem.clear(); return; }
        try { for await (const name of this.dir.keys()) if (name.startsWith(this.prefix)) await this.dir.removeEntry(name); } catch (e) { }
    }
}


export { roundFloatSafe, mapRefsOutsideStrings, normalizeFloatPrecision, wlog, entityBlob, blobEntityBatches, blobEntities, ScratchStore };
