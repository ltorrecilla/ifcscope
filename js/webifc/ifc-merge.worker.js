// js/webifc/ifc-merge.worker.js
// Copied from js/ifc/ifc-worker.js (Merger worker protocol 13) on 2026-12-08 for
// IFCScope P19 (one merged IFC). js/ifc/ belongs to the Merger app and is
// never edited from IFCScope: port wanted fixes here by hand.
// Changes: ES module imports/exports instead of importScripts globals;
// childGraft options.extraScale (viewer pose scale, P19 D55).
// Role: module worker for the IFCScope merged export (ifc-merge-run.js).
// Actions: master, childLoad, childGraft, graft, finalize, abort, ping.
// Removed from the copy: optimize / optimizeFile and Web-IFC deep
// compression (they loaded web-ifc from unpkg).
// ==========================================
// ifc-worker.js - Background Processing Thread
// Entity-aware rewrite: tokenizes STEP by ';' terminators (multi-line safe),
// scales geometry via attribute parsing (no comma-break bug), placement-safe
// deduplication, optimization-level-aware resource dedup, and an iterative
// (stack-overflow-safe) Web-IFC tree-shaker driven by known model IDs.
// ==========================================

// Protocol shared by Merger and the Optimizer extension. Update both page expectations.
const WORKER_PROTO = 13;
import { getLengthUnit, getProjectUnits, getSchema, newIfcGuid, parseEntity, splitStepAttributes, streamStepFile } from './ifc-merge-step-reader.js';
import { cleanupBuildingStoreys } from './ifc-merge-storey.js';
import { createOutputRewriter, rewriteOptimizerOutput } from './ifc-merge-writer.js';
import { createMergeIndex } from './ifc-merge-resources.js';
import { mapRefsOutsideStrings, normalizeFloatPrecision, wlog, entityBlob, ScratchStore } from './ifc-merge-common.js';


function generateNormalizedHash(type, content, applyFloatNorm, decimals) {
    // Formatting is insignificant only outside STEP string literals.
    const segments = content.split(/('(?:[^']|'')*')/);
    for (let i = 0; i < segments.length; i += 2) segments[i] = segments[i].replace(/\s+/g, '');
    let clean = segments.join('');
    if (applyFloatNorm) clean = normalizeFloatPrecision(clean, decimals);
    return `${type}(${clean})`;
}

// Builds a cheap "does this entity mention any swapped id?" probe for small swap
// maps, so the (expensive) callback-replace only runs on entities that need it.
// Returns null for large maps (always resolve).
function makeSwapProbe(swapMap) {
    if (swapMap.size === 0 || swapMap.size > 300) return null;
    const ids = Array.from(swapMap.keys()).map(k => String(k).replace(/\D/g, '')).filter(Boolean);
    if (!ids.length) return null;
    return new RegExp('#(?:' + ids.join('|') + ')(?!\\d)');
}

// Follows swap chains with a hard guard so a cyclic map can never hang the worker.
// Hand-rolled scanner (string-aware, no regex callbacks): ~2x faster than
// String.replace on multi-million-entity files. Returns the same string instance
// when nothing changed. `probe` is accepted for API compatibility and ignored.
function resolveReferences(s, swapMap, probe) {
    if (swapMap.size === 0) return s;
    const n = s.length;
    let out = null, last = 0, i = 0, inStr = false;
    while (i < n) {
        const c = s.charCodeAt(i);
        if (inStr) { if (c === 39) { if (s.charCodeAt(i + 1) === 39) { i += 2; continue; } inStr = false; } i++; continue; }
        if (c === 39) { inStr = true; i++; continue; }
        if (c === 35) {
            let j = i + 1;
            while (j < n) { const d = s.charCodeAt(j); if (d < 48 || d > 57) break; j++; }
            if (j > i + 1) {
                const id = s.substring(i + 1, j);
                if (swapMap.has(id)) {
                    let cur = id, g = 0;
                    while (swapMap.has(cur) && g++ < 100000) cur = swapMap.get(cur);
                    if (out === null) out = '';
                    out += s.substring(last, i + 1) + cur;
                    last = j;
                }
            }
            i = j; continue;
        }
        i++;
    }
    return out === null ? s : out + s.substring(last);
}

// Adds `offset` to every #id reference outside string literals (child-model ID shift).
function offsetReferences(s, offset) {
    const n = s.length;
    let out = '', last = 0, i = 0, inStr = false;
    while (i < n) {
        const c = s.charCodeAt(i);
        if (inStr) { if (c === 39) { if (s.charCodeAt(i + 1) === 39) { i += 2; continue; } inStr = false; } i++; continue; }
        if (c === 39) { inStr = true; i++; continue; }
        if (c === 35) {
            let j = i + 1, v = 0, d;
            while (j < n && (d = s.charCodeAt(j)) >= 48 && d <= 57) { v = v * 10 + (d - 48); j++; }
            if (j > i + 1) { out += s.substring(last, i + 1) + (v + offset); last = j; }
            i = j; continue;
        }
        i++;
    }
    return out + s.substring(last);
}

// --- Numeric scaling helpers ---
// Matches every STEP real form: '0.', '2500.', '-2.', '.5', '1.5E-17', plain ints.
// The '\d+\.\d*' alternative (digits-dot-optional-digits) is what the previous
// regex lacked: trailing-dot reals were split mid-token, leaving an orphaned '.'
// behind the scaled value and corrupting placement coordinates.
const STEP_REAL_RE = /-?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?/g;

// Preserve double precision unless the user explicitly enables float rounding.
function formatStepReal(v) {
    if (!Number.isFinite(v)) throw new Error('Unit conversion produced a non-finite coordinate or measure.');
    let s = v.toString();
    if (/e/i.test(s)) {
        const parts = s.split(/e/i);
        let m = parts[0];
        if (m.includes('.')) { m = m.replace(/0+$/, ''); if (m.endsWith('.')) m += '0'; }
        else m += '.0';
        return m + 'E' + parts[1];
    }
    if (s.includes('.')) {
        s = s.replace(/0+$/, '');
        if (s.endsWith('.')) s += '0';
    } else {
        s += '.0';
    }
    return s;
}

function scaleNum(tok, factor) {
    if (factor === 1) return tok;
    const v = parseFloat(tok);
    return v === v ? formatStepReal(v * factor) : tok;
}
function scaleAllNumbers(str, factor) {
    return str.replace(STEP_REAL_RE, (m) => {
        const v = parseFloat(m);
        return v === v ? formatStepReal(v * factor) : m;
    });
}

// Scales IFC*LENGTHMEASURE / AREA / VOLUME typed values (used in property sets).
const TYPED_MEASURE_RE = /\b(IFC(?:POSITIVE|NONNEGATIVE)?LENGTHMEASURE|IFCAREAMEASURE|IFCVOLUMEMEASURE)\s*\(\s*([^)]*?)\s*\)/gi;
function scaleTypedMeasures(content, factor, factors = {}) {
    if (!/MEASURE/i.test(content)) return content;
    const segments = content.split(/('(?:[^']|'')*')/);
    for (let i = 0; i < segments.length; i += 2) segments[i] = segments[i].replace(TYPED_MEASURE_RE, (m, type, val) => {
        const t = type.toUpperCase();
        const f = t === 'IFCAREAMEASURE' ? factors.area ?? factor * factor : t === 'IFCVOLUMEMEASURE' ? factors.volume ?? factor ** 3 : factor;
        return `${type}(${scaleNum(val, f)})`;
    });
    return segments.join('');
}

// Storey name key: strip quotes, trim, case-insensitive.
function normStoreyName(a) {
    const s = a.replace(/^'|'$/g, '').trim();
    return s ? s.toUpperCase() : null;
}

// Attribute indices exclude angles and dimensionless spline/curve parameters.
// Definitions: buildingSMART IFC2X3 TC1 / IFC4 ADD2 / IFC4.3 profile resources.
const EXTRA_LENGTH_ATTRIBUTES = {
    IFCELLIPSEPROFILEDEF: [3, 4], IFCTRAPEZIUMPROFILEDEF: [3, 4, 5, 6],
    IFCISHAPEPROFILEDEF: [3, 4, 5, 6, 7, 8],
    IFCLSHAPEPROFILEDEF: [3, 4, 5, 6, 7],
    IFCUSHAPEPROFILEDEF: [3, 4, 5, 6, 7, 8],
    IFCTSHAPEPROFILEDEF: [3, 4, 5, 6, 7, 8, 9],
    IFCZSHAPEPROFILEDEF: [3, 4, 5, 6, 7, 8],
    IFCCSHAPEPROFILEDEF: [3, 4, 5, 6, 7],
    IFCASYMMETRICISHAPEPROFILEDEF: [3, 4, 5, 6, 7, 8, 9, 10, 11, 13],
    IFCOFFSETCURVE2D: [1], IFCOFFSETCURVE3D: [1],
    IFCRECTANGULARPYRAMID: [1, 2, 3],
    IFCCONICALSURFACE: [1], IFCTOROIDALSURFACE: [1, 2]
};

// Returns possibly-modified content with length attributes scaled by `factor`.
// Placement/direction entities are intentionally untouched: they are remapped by
// reference, so scaling the points they reference already covers them, and
// direction ratios must remain dimensionless.
function applyScale(type, content, factor, watchSet, factors = {}, schema = 'IFC4') {
    let a;
    if (factor === 1 && type !== 'IFCPROPERTYSINGLEVALUE' && type !== 'IFCQUANTITYAREA' && type !== 'IFCQUANTITYVOLUME') return content;
    if (EXTRA_LENGTH_ATTRIBUTES[type]) {
        a = splitStepAttributes(content);
        let indices = EXTRA_LENGTH_ATTRIBUTES[type];
        if (schema === 'IFC2X3') {
            if (type === 'IFCISHAPEPROFILEDEF') indices = [3, 4, 5, 6, 7];
            if (type === 'IFCASYMMETRICISHAPEPROFILEDEF') indices = [3, 4, 5, 6, 7, 8, 9, 10, 11];
            if (type === 'IFCLSHAPEPROFILEDEF') indices = indices.concat([9, 10]);
            if (type === 'IFCUSHAPEPROFILEDEF') indices = indices.concat([10]);
            if (type === 'IFCTSHAPEPROFILEDEF') indices = indices.concat([12]);
            if (type === 'IFCCSHAPEPROFILEDEF') indices = indices.concat([8]);
        }
        for (const i of indices) if (a[i] && a[i] !== '$' && a[i] !== '*') a[i] = scaleNum(a[i], factor);
        return a.join(',');
    }
    switch (type) {
        case 'IFCCARTESIANPOINT':
            return scaleAllNumbers(content, factor);

        case 'IFCCARTESIANPOINTLIST2D':
        case 'IFCCARTESIANPOINTLIST3D':
            a = splitStepAttributes(content);
            if (a.length >= 1) { a[0] = scaleAllNumbers(a[0], factor); return a.join(','); }
            return content;

        case 'IFCRECTANGLEPROFILEDEF':
            a = splitStepAttributes(content);
            if (a.length > 4) { a[3] = scaleNum(a[3], factor); a[4] = scaleNum(a[4], factor); return a.join(','); }
            return content;

        case 'IFCROUNDEDRECTANGLEPROFILEDEF':
            a = splitStepAttributes(content);
            if (a.length > 5) { a[3] = scaleNum(a[3], factor); a[4] = scaleNum(a[4], factor); a[5] = scaleNum(a[5], factor); return a.join(','); }
            return content;

        case 'IFCCIRCLEPROFILEDEF':
            a = splitStepAttributes(content);
            if (a.length > 3) { a[3] = scaleNum(a[3], factor); return a.join(','); }
            return content;

        case 'IFCCIRCLEHOLLOWPROFILEDEF':
            a = splitStepAttributes(content);
            if (a.length > 4) { a[3] = scaleNum(a[3], factor); a[4] = scaleNum(a[4], factor); return a.join(','); }
            return content;

        case 'IFCEXTRUDEDAREASOLID':
        case 'IFCSURFACEOFLINEAREXTRUSION':
            a = splitStepAttributes(content);
            if (a.length > 3) { a[3] = scaleNum(a[3], factor); return a.join(','); }
            return content;

        case 'IFCBOUNDINGBOX':
        case 'IFCBLOCK':
            a = splitStepAttributes(content);
            if (a.length > 3) { a[1] = scaleNum(a[1], factor); a[2] = scaleNum(a[2], factor); a[3] = scaleNum(a[3], factor); return a.join(','); }
            return content;

        case 'IFCSWEPTDISKSOLID':
            a = splitStepAttributes(content);
            if (a.length > 1) {
                a[1] = scaleNum(a[1], factor);
                if (a.length > 2 && a[2] !== '$') a[2] = scaleNum(a[2], factor);
                return a.join(',');
            }
            return content;

        case 'IFCCIRCLE':
        case 'IFCSPHERE':
            a = splitStepAttributes(content);
            if (a.length > 1) { a[1] = scaleNum(a[1], factor); return a.join(','); }
            return content;

        case 'IFCRIGHTCIRCULARCYLINDER':
        case 'IFCRIGHTCIRCULARCONE':
            a = splitStepAttributes(content);
            if (a.length > 2) { a[1] = scaleNum(a[1], factor); a[2] = scaleNum(a[2], factor); return a.join(','); }
            return content;

        case 'IFCBUILDINGSTOREY':
            a = splitStepAttributes(content);
            if (a.length > 9 && a[9] !== '$') { a[9] = scaleNum(a[9], factor); return a.join(','); }
            return content;

        case 'IFCBUILDING':
            a = splitStepAttributes(content);
            for (const i of [9, 10]) if (a[i] && a[i] !== '$') a[i] = scaleNum(a[i], factor);
            return a.join(',');

        case 'IFCMAPCONVERSION':
        case 'IFCMAPCONVERSIONSCALED':
            a = splitStepAttributes(content);
            // Map offsets use TargetCRS.MapUnit. Only the source-to-target scale changes.
            a[7] = scaleNum(a[7] === '$' ? '1.' : a[7], 1 / factor);
            return a.join(',');

        case 'IFCPROJECTEDCRS':
            a = splitStepAttributes(content);
            if (a[6] === '$') {
                if (!factors.lengthUnitRef) throw new Error('Cannot preserve the implicit map coordinate unit.');
                // Preserve the original map units when the merged project's units change.
                a[6] = factors.lengthUnitRef;
            }
            return a.join(',');

        case 'IFCSITE': // RefElevation
            a = splitStepAttributes(content);
            if (a.length > 11 && a[11] !== '$') { a[11] = scaleNum(a[11], factor); return a.join(','); }
            return content;

        case 'IFCVECTOR': // Magnitude (IfcLengthMeasure)
        case 'IFCCYLINDRICALSURFACE':
            a = splitStepAttributes(content);
            if (a.length > 1) { a[1] = scaleNum(a[1], factor); return a.join(','); }
            return content;

        case 'IFCELLIPSE':
            a = splitStepAttributes(content);
            if (a.length > 2) { a[1] = scaleNum(a[1], factor); a[2] = scaleNum(a[2], factor); return a.join(','); }
            return content;

        case 'IFCEXTRUDEDAREASOLIDTAPERED':
            a = splitStepAttributes(content);
            if (a.length > 3) { a[3] = scaleNum(a[3], factor); return a.join(','); }
            return content;

        case 'IFCGEOMETRICREPRESENTATIONCONTEXT': // Precision
            a = splitStepAttributes(content);
            if (a.length > 3 && a[3] !== '$') { a[3] = scaleNum(a[3], factor); return a.join(','); }
            return content;

        // Quantities: value at attr 3. Area/volume scale with factor^2 / factor^3.
        case 'IFCQUANTITYLENGTH':
            a = splitStepAttributes(content);
            if (a.length > 3 && a[2] === '$') { a[3] = scaleNum(a[3], factor); return a.join(','); }
            return content;
        case 'IFCQUANTITYAREA':
            a = splitStepAttributes(content);
            if (a.length > 3 && a[2] === '$') { a[3] = scaleNum(a[3], factors.area ?? factor * factor); return a.join(','); }
            return content;
        case 'IFCQUANTITYVOLUME':
            a = splitStepAttributes(content);
            if (a.length > 3 && a[2] === '$') { a[3] = scaleNum(a[3], factors.volume ?? factor ** 3); return a.join(','); }
            return content;

        // Typed measures inside property values, e.g. IFCLENGTHMEASURE(2500.).
        case 'IFCPROPERTYSINGLEVALUE':
            a = splitStepAttributes(content);
            if (a[3] !== '$') return content;
            a[2] = scaleTypedMeasures(a[2], factor, factors);
            return a.join(',');

        default:
            return content;
    }
}

// Resource types eligible for placement-safe deduplication.
function isDedupType(type, includeColors) {
    if (type === 'IFCMATERIAL' || /^IFC[A-Z0-9]*PROFILEDEF$/.test(type) ||
        type === 'IFCPROPERTYSINGLEVALUE' || type === 'IFCQUANTITYLENGTH' ||
        type === 'IFCQUANTITYAREA' || type === 'IFCQUANTITYVOLUME' || type === 'IFCQUANTITYWEIGHT' ||
        type === 'IFCQUANTITYCOUNT' || type === 'IFCOWNERHISTORY' || type === 'IFCPERSONANDORGANIZATION' ||
        type === 'IFCAPPLICATION' || type === 'IFCORGANIZATION' || type === 'IFCPERSON' ||
        type === 'IFCUNITASSIGNMENT' || type === 'IFCSIUNIT') return true;
    if (includeColors && type === 'IFCCOLOURRGB') return true;
    return false;
}

// ---------- GlobalId collision repair ----------
// Generates a spec-compliant 22-char compressed IFC GUID. The first
// character carries only the top 2 bits (128 = 2 + 21*6), matching the
// buildingSMART base-64 scheme.
function repairDuplicateGuids(entities, applyFix) {
    const guidAttrRe = /^'([0-9A-Za-z_$]{22})'$/;
    const strOrNull = (a) => a === '$' || (a.length >= 2 && a[0] === "'" && a[a.length - 1] === "'");
    const seen = new Set();
    const repairs = [];
    for (let i = 0; i < entities.length; i++) {
        const p = parseEntity(entities[i]);
        if (!p) continue;
        const attrs = splitStepAttributes(p.content);
        if (attrs.length < 4) continue;
        const m = attrs[0].trim().match(guidAttrRe);
        if (!m) continue;
        if (!/^(#\d+|\$)$/.test(attrs[1].trim())) continue; // OwnerHistory: ref, or $ (IFC4)
        if (!strOrNull(attrs[2].trim())) continue;        // Name: string or $
        if (!strOrNull(attrs[3].trim())) continue;        // Description: string or $
        const g = m[1];
        if (!seen.has(g)) { seen.add(g); continue; }
        if (!applyFix) {
            repairs.push({ type: p.type, id: p.id, oldGuid: g, newGuid: null });
            continue;
        }
        let ng;
        do { ng = newIfcGuid(); } while (seen.has(ng));
        seen.add(ng);
        attrs[0] = `'${ng}'`;
        entities[i] = `#${p.id}= ${p.typeRaw}(${attrs.join(',')});`;
        repairs.push({ type: p.type, id: p.id, oldGuid: g, newGuid: ng });
    }
    return repairs;
}

// ---------- Cross-file resource deduplication (High level only) ----------
function globalResourceDedup(entities, includeColors, floatNorm, dec) {
    const dict = new Map();
    const swap = new Map();
    for (let i = 0; i < entities.length; i++) {
        const p = parseEntity(entities[i]);
        if (!p || !isDedupType(p.type, includeColors)) continue;
        const content = resolveReferences(p.content, swap);
        const hash = generateNormalizedHash(p.type, content, floatNorm, dec);
        if (dict.has(hash)) {
            swap.set(p.id, dict.get(hash));
        } else {
            dict.set(hash, p.id);
            entities[i] = `#${p.id}= ${p.typeRaw}(${content});`;
        }
    }
    if (swap.size === 0) return entities;
    const out = [];
    for (const raw of entities) {
        const p = parseEntity(raw);
        if (p && swap.has(p.id)) continue; // drop duplicate definition
        out.push(raw.includes('#') ? resolveReferences(raw, swap) : raw);
    }
    return out;
}

// ---------- Presentation strip + reference scrub ----------
const PRESENTATION_STRIP_TYPES = new Set([
    'IFCSTYLEDITEM', 'IFCSTYLEDREPRESENTATION', 'IFCPRESENTATIONSTYLEASSIGNMENT',
    'IFCSTYLEASSIGNMENTSELECT', 'IFCSURFACESTYLE', 'IFCSURFACESTYLERENDERING',
    'IFCSURFACESTYLESHADING', 'IFCSURFACESTYLELIGHTING', 'IFCSURFACESTYLEWITHOUTBOUNDARIES',
    'IFCSURFACESTYLEWITHTEXTURES', 'IFCFILLAREASTYLE', 'IFCFILLAREASTYLEHATCHING',
    'IFCFILLAREASTYLETILESYMBOLWITHSTYLE', 'IFCCURVESTYLE', 'IFCCURVESTYLEFONT',
    'IFCCURVESTYLEFONTANDSCALING', 'IFCCURVESTYLEFONTSTYLE', 'IFCCURVESTYLEFONTPATTERN',
    'IFCTEXTSTYLE', 'IFCTEXTSTYLEFONTMODEL', 'IFCTEXTSTYLEFORDEFINEDFONT', 'IFCTEXTSTYLETEXTMODEL',
    'IFCPRESENTATIONLAYERASSIGNMENT', 'IFCPRESENTATIONLAYERWITHSTYLE',
    'IFCCOLOURRGB', 'IFCCOLOURSPECIFICATION', 'IFCDRAUGHTINGPREDEFINEDCOLOUR',
    'IFCDRAUGHTINGPREDEFINEDCURVESTYLEFONT', 'IFCINDEXEDCOLOURMAP',
    'IFCPIXELTEXTURE', 'IFCIMAGETEXTURE', 'IFCBLOBTEXTURE', 'IFCTEXTUREMAP',
    'IFCTEXTURECOORDINATE', 'IFCTEXTURECOORDINATEGENERATOR', 'IFCTEXTUREVERTEX',
    'IFCTEXTUREVERTEXLIST', 'IFCMATERIALDEFINITIONREPRESENTATION'
]);

// Removes styling entities by type, then scrubs every surviving entity so it
// can never point at a deleted id (drops dead list members, nulls dead
// scalar refs). Geometry and spatial structure are untouched.
function scrubRefs(raw, removed) {
    const p = parseEntity(raw);
    if (!p) {
        return mapRefsOutsideStrings(raw, (m, id) => removed.has(id) ? '$' : m);
    }
    const attrs = splitStepAttributes(p.content);
    let changed = false;
    for (let k = 0; k < attrs.length; k++) {
        const a = attrs[k].trim();
        if (a.startsWith('(') && a.endsWith(')')) {
            const inner = a.slice(1, -1);
            if (!inner.includes('#')) continue;
            const items = splitStepAttributes(inner);
            const kept = items.filter(it => {
                const mm = it.trim().match(/^#(\d+)$/);
                return !(mm && removed.has(mm[1]));
            });
            if (kept.length !== items.length) { attrs[k] = '(' + kept.join(',') + ')'; changed = true; }
        } else {
            const mm = a.match(/^#(\d+)$/);
            if (mm && removed.has(mm[1])) { attrs[k] = '$'; changed = true; }
        }
    }
    if (!changed) return raw;
    return `#${p.id}= ${p.typeRaw}(${attrs.join(',')});`;
}

function stripPresentationEntities(entities) {
    const removed = new Set();
    const kept = [];
    for (const raw of entities) {
        const p = parseEntity(raw);
        if (p && PRESENTATION_STRIP_TYPES.has(p.type)) { removed.add(p.id); continue; }
        kept.push(raw);
    }
    let scrubbed = 0;
    for (let i = 0; i < kept.length; i++) {
        if (!kept[i].includes('#')) continue;
        const before = kept[i];
        kept[i] = scrubRefs(kept[i], removed);
        if (kept[i] !== before) scrubbed++;
    }
    return { entities: kept, removed: removed.size, scrubbed };
}

let ACTION_LABEL = 'IFC Merged';

function fmtMB(bytes) { return (bytes / 1048576).toFixed(2) + ' MB'; }
// STEP comments must not contain '*/'; keep file names one-line and safe.
function safeComment(s) { return String(s).replace(/\*\//g, '* /').replace(/[\r\n]+/g, ' '); }

// extraLines: array of strings added after the Module line (e.g. source file list).
function buildBanner(moduleName, source, extraLines) {
    const lines = [
        '* IFC Operations with liteAECO.com',
        `* Action: ${ACTION_LABEL}`,
        `* Module: ${moduleName}`
    ];
    if (source) lines.push(`* Source: ${source}`);
    if (extraLines && extraLines.length) { lines.push('*'); for (const l of extraLines) lines.push('* ' + safeComment(l)); }
    return '/******************************************************\n' + lines.join('\n') + '\n*******************************************************/';
}

// Appends context ids to IfcProject.RepresentationContexts (attr index 7).
function attachContextsToProject(entities, projectId, contextIds) {
    for (let i = 0; i < entities.length; i++) {
        const p = parseEntity(entities[i]);
        if (!p || p.type !== 'IFCPROJECT' || p.id !== String(projectId)) continue;
        const attrs = splitStepAttributes(p.content);
        if (attrs.length < 9) return 0;
        const cur = attrs[7].trim();
        const existing = cur.startsWith('(') ? (cur.slice(1, -1).match(/#\d+/g) || []) : [];
        const set = new Set(existing);
        let added = 0;
        for (const id of contextIds) { const ref = '#' + id; if (!set.has(ref)) { set.add(ref); added++; } }
        attrs[7] = '(' + Array.from(set).join(',') + ')';
        entities[i] = `#${p.id}= ${p.typeRaw}(${attrs.join(',')});`;
        return added;
    }
    return 0;
}


function extractStoreys(entities) {
    const storeys = [];
    for (const raw of entities) {
        const p = parseEntity(raw);
        if (!p || p.type !== 'IFCBUILDINGSTOREY') continue;
        const attrs = splitStepAttributes(p.content);
        const name = attrs.length > 2 ? normStoreyName(attrs[2]) : null;
        const elevationStr = attrs.length > 9 ? attrs[9] : '$';
        const elevation = elevationStr !== '$' ? parseFloat(elevationStr) : null;
        storeys.push({ id: p.id, name, elevation });
    }
    return storeys;
}



// ==========================================
// WORKFLOW: Merge coordinator (master streaming, graft assembly, finalize)
// The main thread only orchestrates; every entity string lives here.
// ==========================================

let coord = null;      // coordinator state across 'master' -> 'graft'* -> 'finalize'
let childState = null; // child worker state across 'load' -> 'graft'

async function coordMaster(d) {
    const o = d.options;
    let source = d.file;
    let deepUsed = false;
    const store = await ScratchStore.create(!!o.useScratchDisk);
    // Publish storage immediately so abort also cleans up failed master parsing.
    coord = { store };
    wlog(`Scratch storage: ${store.kind === 'opfs' ? 'OPFS (disk-backed)' : 'memory'}.`);

    if (o.optDeepCompress) throw new Error('Deep compression is not available in IFCScope.');

    wlog(`Master: streaming ${(source.size / 1048576).toFixed(1)} MB...`);
    const storeyEntities = [];
    await store.put('src0', new Blob());
    const m = await streamStepFile(source, {
        collectEntities: false,
        onEntity: (raw, type) => {
            if (type === 'IFCBUILDINGSTOREY' && !o.optMergeDuplicateStoreys && o.optStorey !== 'keep' && o.optBuilding === 'merge') storeyEntities.push(raw);
        },
        onBatch: records => store.append('src0', records),
        onProgress: (done, total) => wlog(`Master: ${(done / 1048576).toFixed(0)} / ${(total / 1048576).toFixed(0)} MB read...`)
    });
    const units = getProjectUnits(m.unitText);
    const unit = units.length?.name || 'UNKNOWN';
    const schema = getSchema(m.header);
    const pProject = m.firstOfType.IFCPROJECT || null;
    if (!pProject) throw new Error("Missing IFCPROJECT root node in the Master File.");
    if (schema === 'UNKNOWN') throw new Error('Missing FILE_SCHEMA in the parent model.');
    if (!units.length) throw new Error('Cannot resolve the parent project length unit.');
    const pTrees = {
        pProject,
        pSite: m.firstOfType.IFCSITE || null,
        pBuilding: m.firstOfType.IFCBUILDING || null,
        pOwnerHistory: m.firstOfType.IFCOWNERHISTORY || null,
        pStoreys: extractStoreys(storeyEntities)
    };
    wlog(`Master: parsed ${m.entityCount} entities (max #${m.maxId}).`);

    coord = { store, header: m.header, footer: m.footer, maxId: m.maxId, unit, pTrees, contextIds: [], sources: [{ key: 'src0', name: d.fileName || d.file.name || 'master', size: d.file.size }], deepUsed };
    return { maxId: m.maxId, unit, units, schema, pTrees };
}

async function coordGraft(d) {
    if (!coord) throw new Error("Coordinator not initialised (call 'master' first).");
    const key = 'src' + coord.sources.length;
    if (!(d.blob instanceof Blob)) throw new Error('Child graft must provide an entity Blob.');
    const blob = d.blob;
    await coord.store.put(key, blob);
    coord.sources.push({ key, name: d.fileName, size: d.fileSize || 0 });
    if (d.contextIds) coord.contextIds.push(...d.contextIds);
    return { stored: key, bytes: blob.size };
}

function encodeRecs(recs) {
    const enc = new TextEncoder();
    const parts = [];
    let strings = [], chars = 0;
    const limit = 1048576;
    const flush = () => {
        if (strings.length) parts.push(enc.encode(strings.join('')).buffer);
        strings = []; chars = 0;
    };
    for (const rec of recs) {
        for (let start = 0; start < rec.text.length;) {
            let end = Math.min(rec.text.length, start + limit);
            if (end < rec.text.length && rec.text.charCodeAt(end - 1) >= 0xD800 && rec.text.charCodeAt(end - 1) <= 0xDBFF) end--;
            const text = rec.text.slice(start, end);
            strings.push(text); chars += text.length; start = end;
            if (chars >= limit) flush();
        }
        strings.push('\n'); chars++;
        if (chars >= limit) flush();
    }
    flush();
    return parts;
}

// ---------- Shared per-source finalize pass ----------
// Used by the merger (one call per parked source) and by the optimizer (single file).
// Passes, in order: [dedup vs global dict] -> presentation strip+scrub -> GUID repair -> float -> sort -> encode.
// `st` carries cross-source state: dict/swap (dedup), seenGuids, repairs and counters.
function newFinalizeState(o) {
    return {
        o,
        dict: new Map(), swap: new Map(),
        seenGuids: new Set(), guidRepairs: [], guidRepairCount: 0,
        dedupRemoved: 0, stripRemoved: 0, stripScrubbed: 0, charsReduced: 0, total: 0
    };
}

function processSource(entities, st, hooks) {
    const o = st.o;
    const dedup = !!o.dedupResources;
    const guidMode = o.guidRepair || 'off'; // 'fix' | 'report' | 'off'
    const guidAttrRe = /^'([0-9A-Za-z_$]{22})'$/;
    const strOrNull = (a) => a === '$' || (a.length >= 2 && a[0] === "'" && a[a.length - 1] === "'");

    if (hooks && hooks.before) hooks.before(entities);

    // (A) resource dedup against the shared dict (placement-safe types only, aligned with the merger)
    if (dedup && !(hooks && hooks.indexed)) {
        for (let i = 0; i < entities.length; i++) {
            const p = parseEntity(entities[i]);
            if (!p || !isDedupType(p.type, o.optDedupColors) || (o.optStripPresentation && PRESENTATION_STRIP_TYPES.has(p.type))) continue;
            const content = resolveReferences(p.content, st.swap);
            const hash = generateNormalizedHash(p.type, content, o.optFloatPrecision, o.floatPrecisionVal);
            if (st.dict.has(hash)) { st.swap.set(p.id, st.dict.get(hash)); st.dedupRemoved++; }
            else { st.dict.set(hash, p.id); entities[i] = `#${p.id}= ${p.typeRaw}(${content});`; }
        }
    }
    const probe = dedup ? makeSwapProbe(st.swap) : null;

    // (C) presentation strip: ids are per-source, refs never cross sources
    const removed = hooks && hooks.removed || new Set();
    if (o.optStripPresentation && !(hooks && hooks.indexed)) {
        for (const raw of entities) {
            const p = parseEntity(raw);
            if (p && PRESENTATION_STRIP_TYPES.has(p.type)) removed.add(p.id);
        }
    }

    const recs = [];
    for (let i = 0; i < entities.length; i++) {
        let raw = entities[i];
        entities[i] = null;
        const p = parseEntity(raw);
        if (p) {
            if (dedup && st.swap.has(p.id)) continue;
            if (removed.size && removed.has(p.id)) { st.stripRemoved++; continue; }
        }
        if (dedup && st.swap.size && raw.includes('#')) {
            const before = raw;
            raw = resolveReferences(raw, st.swap, probe);
            // Merging can repeat a member of a SET or UNIQUE list; the schema forbids that.
            if (st.dedupeUniqueMembers && raw !== before) raw = st.dedupeUniqueMembers(raw);
        }
        if (removed.size && raw.includes('#')) { const b = raw; raw = scrubRefs(raw, removed); if (raw !== b) st.stripScrubbed++; }

        // (B) GUID collision repair (IfcRoot signature: guid, ownerhistory ref|$, name, description)
        if (guidMode !== 'off' && p && p.content.charCodeAt(0) === 39 && p.content.charCodeAt(23) === 39 && p.content.charCodeAt(24) === 44) {
            const attrs = splitStepAttributes(p.content);
            if (attrs.length >= 4) {
                const m = attrs[0].trim().match(guidAttrRe);
                if (m && /^(#\d+|\$)$/.test(attrs[1].trim()) && strOrNull(attrs[2].trim()) && strOrNull(attrs[3].trim())) {
                    const g = m[1];
                    if (!st.seenGuids.has(g)) st.seenGuids.add(g);
                    else if (guidMode === 'fix') {
                        let ng; do { ng = newIfcGuid(); } while (st.seenGuids.has(ng));
                        st.seenGuids.add(ng);
                        const q = parseEntity(raw); const a2 = splitStepAttributes(q.content);
                        a2[0] = `'${ng}'`;
                        raw = `#${q.id}= ${q.typeRaw}(${a2.join(',')});`;
                        st.guidRepairCount++;
                        if (st.guidRepairs.length < 20) st.guidRepairs.push({ type: p.type, id: p.id, oldGuid: g, newGuid: ng });
                    } else {
                        st.guidRepairCount++;
                        if (st.guidRepairs.length < 20) st.guidRepairs.push({ type: p.type, id: p.id, oldGuid: g, newGuid: null });
                    }
                }
            }
        }

        // (D) float precision
        if (o.optFloatPrecision && raw.indexOf('.') !== -1) { const b = raw; raw = normalizeFloatPrecision(raw, o.floatPrecisionVal); st.charsReduced += b.length - raw.length; }
        // (D2) optional renumbering/compact formatting, when no later pass removes records
        if (st.outputRewriter) raw = st.outputRewriter.rewrite(raw);

        if (p) recs.push({ id: parseInt(p.id, 10), text: raw });
        else { const mm = raw.match(/^#(\d+)\s*=/); if (mm) recs.push({ id: parseInt(mm[1], 10), text: raw }); }
    }

    // (E) sort within source, encode
    recs.sort((a, b) => a.id - b.id);
    st.total += recs.length;
    if (st.outputIds) for (const rec of recs) st.outputIds.push(rec.id);
    return encodeRecs(recs);
}

function logFinalizeSummary(st, label) {
    const o = st.o;
    if (o.dedupResources) wlog(`${label}: removed ${st.dedupRemoved} duplicate resource(s).`);
    if (st.guidRepairCount > 0) {
        if (o.guidRepair === 'fix') wlog(`GlobalId repair: regenerated ${st.guidRepairCount} duplicate GlobalId(s):`);
        else wlog(`⚠ Found ${st.guidRepairCount} duplicate GlobalId(s) — left untouched. Duplicate GlobalIds are invalid IFC; enable the repair option to fix them.`, true);
        const detail = st.guidRepairs;
        for (const r of detail) wlog(`  ${r.type} #${r.id}: ${r.oldGuid}${r.newGuid ? ' -> ' + r.newGuid : ''}`);
        if (st.guidRepairCount > detail.length) wlog(`  ... and ${st.guidRepairCount - detail.length} more.`);
    }
    if (o.optStripPresentation) wlog(`Presentation strip: removed ${st.stripRemoved} styling entities, scrubbed ${st.stripScrubbed} reference(s).`);
    if (o.optFloatPrecision) wlog(`Float normalization (${o.floatPrecisionVal} dp): removed ~${st.charsReduced.toLocaleString()} characters.`);
    wlog(`Processed ${st.total} entities.`);
}

function headerBytes(header, moduleName, extraLines) {
    // streamStepFile already removes comments while preserving quoted content.
    return new TextEncoder().encode(header.trim() + '\n\n' + buildBanner(moduleName, null, extraLines) + '\nDATA;\n').buffer;
}

// Merger finalize: one parked source at a time.
async function coordFinalize(d) {
    if (!coord) throw new Error("Coordinator not initialised (call 'master' first).");
    const o = d.options;
    const st = newFinalizeState({
        dedupResources: o.optLevel !== 'none' || !!o.optGeometryDedup,
        guidRepair: o.guidRepair || (o.optLevel !== 'none' ? 'fix' : 'report'),
        optDedupColors: o.optDedupColors, optFloatPrecision: o.optFloatPrecision, floatPrecisionVal: o.floatPrecisionVal,
        optStripPresentation: o.optStripPresentation
    });
    const srcLines = [`Date: ${new Date().toISOString().slice(0, 19).replace('T', ' ')} UTC`, 'Source files:'];
    coord.sources.forEach((s, i) => srcLines.push(`  ${i === 0 ? 'Parent' : 'Child ' + i}: ${s.name} (${fmtMB(s.size)})`));
    const parts = [new Blob([headerBytes(coord.header, coord.deepUsed ? 'web-ifc/IfcLoader V.0.0.77 + liteAECO text engine' : 'liteAECO text engine', srcLines)])];
    let attached = 0;
    // The parent's IfcProject also lists the children's representation contexts.
    const rewriteFor = s => raw => {
        if (s !== 0 || !coord.contextIds.length || !/^#\d+\s*=\s*IFCPROJECT\s*\(/i.test(raw)) return raw;
        const one = [raw];
        attached = attachContextsToProject(one, coord.pTrees.pProject, coord.contextIds);
        return one[0];
    };
    const stripped = type => o.optStripPresentation && PRESENTATION_STRIP_TYPES.has(type);

    // Optional geometry merge: one index across every source (child ids are
    // already offset), so identical resources merge between models too.
    const schema = getSchema(coord.header);
    const mergeIndex = o.optGeometryDedup ? createMergeIndex(schema, {
        floatDecimals: o.optFloatPrecision ? (o.floatPrecisionVal || 6) : null, isRemoved: stripped
    }) : null;
    if (o.optGeometryDedup && !mergeIndex) wlog(`Geometry merge has no policy for schema ${schema}; using standard resource deduplication.`, true);
    if (mergeIndex) {
        for (let s = 0; s < coord.sources.length; s++) {
            const rewrite = rewriteFor(s);
            for await (const records of coord.store.batches(coord.sources[s].key)) for (const original of records) mergeIndex.visit(rewrite(original));
        }
        const merged = mergeIndex.finish();
        st.swap = merged.swap; st.dedupRemoved = merged.swap.size;
        st.dedupeUniqueMembers = mergeIndex.dedupeUniqueMembers;
        const top = [...merged.mergedByType].sort((a, b) => b[1] - a[1]).slice(0, 6).map(([type, n]) => `${type} ${n.toLocaleString()}`);
        wlog(`Geometry merge: ${merged.swap.size.toLocaleString()} duplicate entities merged across ${coord.sources.length} model(s)${top.length ? ` (${top.join(', ')})` : ''}.`);
    }

    for (let s = 0; s < coord.sources.length; s++) {
        const src = coord.sources[s];
        wlog(`Finalize ${s + 1}/${coord.sources.length}: ${src.name}...`);
        const rewrite = rewriteFor(s);
        // First pass indexes all replacements, including forward references.
        // Second pass reads bounded batches; the full source is never decoded at once.
        const removed = new Set();
        if (st.o.dedupResources || o.optStripPresentation) for await (const records of coord.store.batches(src.key)) for (const original of records) {
            const raw = rewrite(original);
            const p = parseEntity(raw);
            if (!p) continue;
            if (stripped(p.type)) removed.add(p.id);
            if (mergeIndex || !st.o.dedupResources || !isDedupType(p.type, o.optDedupColors) || stripped(p.type)) continue;
            const content = resolveReferences(p.content, st.swap);
            const hash = generateNormalizedHash(p.type, content, o.optFloatPrecision, o.floatPrecisionVal);
            if (st.dict.has(hash)) { st.swap.set(p.id, st.dict.get(hash)); st.dedupRemoved++; }
            else st.dict.set(hash, p.id);
        }
        let batch = [], chars = 0;
        const flush = () => {
            if (!batch.length) return;
            for (const buffer of processSource(batch, st, { indexed: true, removed })) parts.push(new Blob([buffer]));
            batch = []; chars = 0;
        };
        for await (const records of coord.store.batches(src.key)) for (const original of records) {
            const raw = rewrite(original);
            batch.push(raw); chars += raw.length;
            if (chars >= 1048576) flush();
        }
        flush();
        await coord.store.remove(src.key);
    }
    parts.push(new Blob([coord.footer]));

    if (attached) wlog(`Attached ${attached} child representation context(s) to master IfcProject #${coord.pTrees.pProject}.`);
    logFinalizeSummary(st, mergeIndex ? 'Geometry merge' : 'Global resource dedup');

    let blob = await cleanupBuildingStoreys(new Blob(parts, { type: 'application/x-step' }), o);
    blob = await rewriteOptimizerOutput(blob, o, parts[0]);
    const bytes = blob.size;
    await coord.store.cleanup();
    coord = null;
    return { blob, bytes };
}

async function coordAbort() {
    if (coord && coord.store) await coord.store.cleanup();
    coord = null;
    return { ok: true };
}

// Merger/Optimizer operations. Property sessions belong to ifc-pset-worker.js.
const COORD_ACTIONS = { master: coordMaster, graft: coordGraft, finalize: coordFinalize, abort: coordAbort };

// Handshake: the page waits for this before sending work.
self.postMessage({ type: 'ready', proto: WORKER_PROTO });

const generalIdRegex = /#(\d+)\b/g;

// --- Main Worker Execution Router ---
self.onmessage = async function (e) {
    const d = e.data || {};
    if (d.action && COORD_ACTIONS[d.action]) {
        try {
            const res = await COORD_ACTIONS[d.action](d);
            const transfer = (res && res.parts) ? res.parts : [];
            self.postMessage({ type: 'result', reqId: d.reqId, ...res }, transfer);
        } catch (err) {
            self.postMessage({ type: 'error', reqId: d.reqId, msg: err.message });
        }
        return;
    }
    try {
        if (d.action === 'ping') { self.postMessage({ type: 'pong', proto: WORKER_PROTO }); return; }

        // --- Child-model workflow, phase 1: 'load' ---
        // Decode + tokenize (+ optional per-child Web-IFC deep compression), report
        // maxId/schema so the page can assign this child's ID offset. The parsed
        // entities stay in this worker until phase 2 arrives.
        if (d.action === 'childLoad') {
            const { file, fileName, options } = d;
            if (!file) throw new Error("childLoad: file missing");
            let source = file;
            if (options && options.optDeepCompress) throw new Error('Deep compression is not available in IFCScope.');
            // Streamed like the master: no whole-file string, same tokenizer, same encoding handling.
            const spatialTypes = new Set(['IFCPROJECT', 'IFCSITE', 'IFCBUILDING', 'IFCBUILDINGSTOREY', 'IFCOWNERHISTORY', 'IFCGEOMETRICREPRESENTATIONCONTEXT']);
            const spatialEntities = [];
            const ents = await streamStepFile(source, { collectEntities: false, name: fileName,
                onEntity: (raw, type) => { if (spatialTypes.has(type)) spatialEntities.push(raw); }
            });
            if (!ents.firstOfType.IFCPROJECT) throw new Error(`"${fileName}" has no IFCPROJECT root.`);
            const units = getProjectUnits(ents.unitText);
            if (!units.length) throw new Error(`"${fileName}" has an unresolved project length unit.`);
            const schema = getSchema(ents.header);
            if (schema === 'UNKNOWN' || (d.schema1 && schema !== d.schema1)) throw new Error(`"${fileName}" has incompatible schema ${schema}; expected ${d.schema1 || 'a declared IFC schema'}.`);
            childState = { fileName, entities: spatialEntities, source, units, schema };
            self.postMessage({ type: 'loaded', reqId: d.reqId, fileName, maxId: ents.maxId, schema: childState.schema });
            return;
        }

        // --- Child-model workflow, phase 2: 'graft' ---
        if (d.action !== 'childGraft') throw new Error(`Unknown worker request (action: ${d.action || 'none'})`);
        if (!childState) throw new Error("childGraft: 'childLoad' must run first");
        const { offset, pTrees, options } = d;
        const fileName = childState.fileName;
        let childEntities = childState.entities;
        const units2 = childState.units;
        const schema = childState.schema;
        const source = childState.source;
        childState = null;
        if (!d.units1?.length) throw new Error('Missing parent project length unit.');
        // IFCScope P19: options.extraScale = the viewer pose scale of this child,
        // applied with the unit factor (geometry, placements, quantities). 1 = Merger behaviour.
        const extraScale = Number(options?.extraScale) > 0 ? Number(options.extraScale) : 1;
        const scaleFactor = units2.length.factor / d.units1.length.factor * extraScale;
        const factors = {};
        factors.lengthUnitRef = '#' + units2.length.id;
        for (const kind of ['area', 'volume']) {
            const power = kind === 'area' ? 2 : 3;
            const parent = d.units1[kind]?.factor ?? d.units1.length.factor ** power;
            const child = units2[kind]?.factor ?? units2.length.factor ** power;
            factors[kind] = child / parent * extraScale ** power;
        }
        if (!Number.isFinite(scaleFactor) || !Number.isFinite(factors.area) || !Number.isFinite(factors.volume)) throw new Error('Cannot resolve compatible project units.');
        if (!Number.isSafeInteger(offset) || offset <= 0) throw new Error('Invalid child identifier offset.');

        let cProject;
        const cSites = [], cBuildings = [], cOwnerHistories = [], contextIds = [];
        let scaledMeasures = 0;

        // --- Pass 1: scale geometry, then apply the global ID offset ---
        for (let i = 0; i < childEntities.length; i++) {
            let raw = childEntities[i];
            if (!raw) continue;

            const p = parseEntity(raw);

            if (p && (scaleFactor !== 1.0 || factors.area !== 1 || factors.volume !== 1)) {
                const scaled = applyScale(p.type, p.content, scaleFactor, null, factors, schema);
                if (scaled !== p.content) {
                    raw = `#${p.id}= ${p.typeRaw}(${scaled});`;
                    if (p.type === 'IFCPROPERTYSINGLEVALUE' || p.type.startsWith('IFCQUANTITY')) scaledMeasures++;
                }
            }

            // Offset every express ID reference in the entity.
            raw = offsetReferences(raw, offset);
            childEntities[i] = raw;

            if (p) {
                if (!Number.isSafeInteger(Number(p.id) + offset)) throw new Error('Merged identifiers exceed the safe integer range.');
                const newId = String(parseInt(p.id, 10) + offset);
                if (p.type === 'IFCPROJECT') cProject = newId;
                else if (p.type === 'IFCSITE') cSites.push(newId);
                else if (p.type === 'IFCBUILDING') cBuildings.push(newId);
                else if (p.type === 'IFCOWNERHISTORY') cOwnerHistories.push(newId);
                else if (p.type === 'IFCGEOMETRICREPRESENTATIONCONTEXT') contextIds.push(newId);
            }
        }

        const swapMap = new Map();

        // Resource deduplication is centralized; no parent dictionary clones.

        // --- Relational mappings (graft child spatial tree onto master) ---
        // All child sites/buildings/owner histories are remapped, not just the last one found.
        if (cProject) swapMap.set(cProject, pTrees.pProject);
        if (options.optMeta === 'merge' && pTrees.pOwnerHistory) cOwnerHistories.forEach(id => swapMap.set(id, pTrees.pOwnerHistory));
        if (options.optSite === 'merge' && pTrees.pSite) cSites.forEach(id => swapMap.set(id, pTrees.pSite));
        if (options.optBuilding === 'merge' && pTrees.pBuilding && options.optSite === 'merge') {
            // A building can only be grafted onto the master building if the site is
            // also merged; otherwise it would aggregate under two different sites.
            cBuildings.forEach(id => swapMap.set(id, pTrees.pBuilding));
        }

        if (!options.optMergeDuplicateStoreys && options.optStorey !== 'keep' && options.optBuilding === 'merge') {
            const cStoreys = [];
            for (const raw of childEntities) {
                const p = parseEntity(raw);
                if (!p || p.type !== 'IFCBUILDINGSTOREY') continue;
                const attrs = splitStepAttributes(p.content);
                const name = attrs.length > 2 ? normStoreyName(attrs[2]) : null;
                const elevationStr = attrs.length > 9 ? attrs[9] : '$';
                const elevation = elevationStr !== '$' ? parseFloat(elevationStr) : null;
                cStoreys.push({ id: p.id, name, elevation });
            }

            for (const cStorey of cStoreys) {
                for (const pStorey of pTrees.pStoreys) {
                    if ((options.optStorey === 'name' && cStorey.name === pStorey.name && cStorey.name) ||
                        (options.optStorey === 'elevation' && cStorey.elevation !== null && pStorey.elevation !== null && Math.abs(cStorey.elevation - pStorey.elevation) < 0.001)) {
                        swapMap.set(cStorey.id, pStorey.id);
                        break;
                    }
                }
            }
        }

        // Stream the actual file after its spatial mappings and offset are known.
        // Only hierarchy records survive childLoad; geometry never forms a file-sized array.
        const probe = makeSwapProbe(swapMap);
        const transform = original => {
                let raw = original;
                let p = parseEntity(raw);
                if (!p) throw new Error(`Malformed child entity in "${fileName}".`);
                if (scaleFactor !== 1 || factors.area !== 1 || factors.volume !== 1) {
                    const scaled = applyScale(p.type, p.content, scaleFactor, null, factors, schema);
                    if (scaled !== p.content) {
                        raw = `#${p.id}= ${p.typeRaw}(${scaled});`;
                        if (p.type === 'IFCPROPERTYSINGLEVALUE' || p.type.startsWith('IFCQUANTITY')) scaledMeasures++;
                    }
                }
                if (!Number.isSafeInteger(Number(p.id) + offset)) throw new Error('Merged identifiers exceed the safe integer range.');
                raw = offsetReferences(raw, offset);
                const id = String(Number(p.id) + offset);

                // Drop entities whose definition was merged into a master node.
                if (swapMap.has(id)) return '';

                // Prune redundant aggregation links whose related objects collapsed.
                if (p && p.type === 'IFCRELAGGREGATES') {
                    p = parseEntity(raw);
                    const attrs = splitStepAttributes(p.content);
                    if (attrs.length > 5) {
                        const listStr = attrs[5].trim();
                        if (listStr.startsWith('(') && listStr.endsWith(')')) {
                            const items = listStr.slice(1, -1).split(',').map(s => s.trim()).filter(Boolean);
                            const kept = items.filter(ref => !swapMap.has(ref.replace('#', '')));
                            if (kept.length === 0) return '';
                            if (kept.length !== items.length) {
                                attrs[5] = '(' + kept.join(',') + ')';
                                raw = `#${p.id}= ${p.typeRaw}(${attrs.join(',')});`;
                            }
                        }
                    }
                }

                // Chain-safe reference remap for everything that survives.
                if (raw.includes('#')) raw = resolveReferences(raw, swapMap, probe);
                return raw;
        };
        const chunks = [];
        await streamStepFile(source, { collectEntities: false, name: fileName,
            onBatch: records => {
                for (let i = 0; i < records.length; i++) records[i] = transform(records[i]);
                chunks.push(entityBlob(records));
            }
        });

        const result = {
            success: true,
            fileName: fileName,
            scaleFactor: scaleFactor,
            scaledMeasures: scaledMeasures,
            contextIds: contextIds
        };
        result.blob = new Blob(chunks);
        childEntities = null;
        result.reqId = d.reqId;
        self.postMessage(result);

    } catch (error) {
        if (e.data && e.data.action === 'optimize') {
            self.postMessage({ type: 'error', msg: error.message });
        } else {
            childState = null;
            self.postMessage({ type: 'error', reqId: d.reqId, success: false, error: error.message, msg: error.message });
        }
    }
};
