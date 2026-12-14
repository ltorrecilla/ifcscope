/* Pure interchange validation and legacy review adapter. No IFC evaluation or
 * project mutation. Diagnostics distinguish malformed data from unsupported
 * capabilities; original legacy data stays attached to every migration review. */
(function (root) {
    'use strict';
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const types = ['Uniqueness', 'GuidUniqueness', 'Regex', 'ForbiddenValues', 'Cross-Property', 'Conditional', 'Orphan', 'ElevationAlignment'];
    const relations = ['contained_in', 'aggregated_in', 'host', 'system'];
    const clone = v => JSON.parse(JSON.stringify(v));
    const diagnostic = (status, code, path, message) => ({ status, code, path, message });
    // Structural inspection is not model execution. The worker advertises v1
    // support, with binding/resource diagnostics retaining incomplete coverage.
    const manifest = Object.freeze({
        name: 'IFCScope IDS 1.0 and QCheck v1 consumer',
        document_versions: Object.freeze(['1.0']), check_versions: Object.freeze(types.map(type => Object.freeze({type, version:1}))),
        ids_conformance: false, ids_versions: Object.freeze(['1.0']),
        ids_facets: Object.freeze(['entity', 'attribute', 'property', 'classification', 'material', 'partOf']),
        ids_restrictions: Object.freeze(['enumeration', 'pattern', 'length', 'minLength', 'maxLength', 'minInclusive', 'maxInclusive', 'minExclusive', 'maxExclusive']),
        ifc_versions: Object.freeze(['IFC2X3', 'IFC4', 'IFC4X3_ADD2']),
        official_fixture_ifc_versions: Object.freeze(['IFC2X3', 'IFC4']),
        legacy_profiles: Object.freeze(['legacy-v0']), known_defects: Object.freeze([]),
        legacy_check_modes: Object.freeze({
            Uniqueness: 'selected class; trimmed values; blank/dash excluded',
            GuidUniqueness: 'valid IFC GlobalId; selected class or model',
            Regex: 'bounded ECMAScript subset; supported slash flags',
            ForbiddenValues: 'exact/contains; explicit case/whitespace options',
            'Cross-Property': 'full-value literals and fixed masks; self/container/aggregate/host',
            Conditional: 'explicit same-object class; typed equality',
            Orphan: 'spatial/hierarchical/hosting/system; damaged edges are errors',
            ElevationAlignment: 'legacy height envelope unsupported; explicit migration required'
        })
    });

    // Strict structural validation of v1. Regex is compiled, never executed.
    function validate(document) {
        const issues = [];
        const add = (code, path, message, status = 'invalid') => issues.push(diagnostic(status, code, path, message));
        function shape(v, required, optional, path) {
            if (!object(v)) { add('object', path, 'Expected an object.'); return false; }
            required.forEach(k => { if (!own(v, k)) add('required', path + '.' + k, 'Required field is missing.'); });
            Object.keys(v).forEach(k => { if (![...required, ...optional].includes(k)) add('unknown_field', path + '.' + k, 'Unknown execution field.'); });
            return true;
        }
        const text = (v, p, empty = false) => { if (typeof v !== 'string' || (!empty && !v.trim())) add('string', p, 'Expected a string' + (empty ? '.' : ' with a value.')); };
        const choice = (v, values, p) => { if (!values.includes(v)) add('enum', p, 'Expected one of: ' + values.join(', ')); };
        const bool = (v, p) => { if (typeof v !== 'boolean') add('boolean', p, 'Expected a boolean.'); };
        const id = (v, p) => { if (typeof v !== 'string' || !uuid.test(v)) add('uuid', p, 'Expected a lowercase UUID.'); };
        function target(v, p) {
            if (!object(v)) { add('target', p, 'Expected a target.'); return; }
            if (v.kind === 'property') { shape(v, ['kind', 'pset', 'name'], [], p); text(v.pset, p + '.pset'); }
            else { shape(v, ['kind', 'name'], [], p); choice(v.kind, ['attribute'], p + '.kind'); }
            text(v.name, p + '.name');
        }
        function condition(v, p, exists) {
            if (!object(v)) { add('condition', p, 'Expected a condition.'); return; }
            const field = exists && own(v, 'exists') ? 'exists' : 'equals';
            shape(v, ['target', field], [], p); target(v.target, p + '.target');
            if (field === 'exists') choice(v.exists, [true], p + '.exists');
            else if (!['string', 'boolean', 'number'].includes(typeof v.equals) || (typeof v.equals === 'number' && !Number.isFinite(v.equals))) add('literal', p + '.equals', 'Expected a finite typed literal.');
        }
        if (!object(document)) return [diagnostic('invalid', 'document', '$', 'Expected a JSON object.')];
        if (document.format !== 'liteaeco-qcheck' || document.format_version !== '1.0') {
            const malformed = typeof document.format !== 'string' || typeof document.format_version !== 'string';
            return [diagnostic(malformed ? 'invalid' : 'unsupported', 'document_version', '$', 'Unsupported or malformed document format/version; no legacy fallback.')];
        }
        shape(document, ['format', 'format_version', 'document_id', 'revision', 'ids_binding', 'metadata', 'rules'], ['description'], '$');
        id(document.document_id, '$.document_id');
        if (!Number.isSafeInteger(document.revision) || document.revision < 1) add('revision', '$.revision', 'Expected a positive safe integer.');
        if (!object(document.metadata)) add('metadata', '$.metadata', 'Expected display metadata object.');
        if (own(document, 'description')) text(document.description, '$.description', true);
        const specificationIds = new Set(), identifiers = new Set();
        if (document.ids_binding !== null && shape(document.ids_binding, ['filename', 'sha256', 'specifications'], [], '$.ids_binding')) {
            const binding = document.ids_binding;
            text(binding.filename, '$.ids_binding.filename');
            if (!/^[0-9a-f]{64}$/.test(binding.sha256 || '')) add('hash', '$.ids_binding.sha256', 'Expected a SHA-256 hex digest.');
            if (!Array.isArray(binding.specifications)) add('array', '$.ids_binding.specifications', 'Expected an array.');
            else binding.specifications.forEach((s, i) => {
                const p = '$.ids_binding.specifications[' + i + ']';
                if (!shape(s, ['id', 'identifier'], [], p)) return;
                id(s.id, p + '.id'); text(s.identifier, p + '.identifier');
                if (specificationIds.has(s.id) || identifiers.has(s.identifier)) add('duplicate', p, 'Ambiguous specification mapping.');
                specificationIds.add(s.id); identifiers.add(s.identifier);
            });
        }
        if (!Array.isArray(document.rules)) { add('array', '$.rules', 'Expected an array.'); return issues; }
        const ids = new Set();
        document.rules.forEach((rule, i) => {
            const p = '$.rules[' + i + ']';
            if (!shape(rule, ['id', 'name', 'enabled', 'severity', 'scope', 'check'], ['description', 'metadata'], p)) return;
            id(rule.id, p + '.id');
            if (ids.has(rule.id)) add('duplicate', p + '.id', 'Duplicate rule ID.');
            ids.add(rule.id); text(rule.name, p + '.name'); bool(rule.enabled, p + '.enabled');
            choice(rule.severity, ['error', 'warning', 'info'], p + '.severity');
            if (own(rule, 'description')) text(rule.description, p + '.description', true);
            if (own(rule, 'metadata') && !object(rule.metadata)) add('metadata', p + '.metadata', 'Expected display metadata object.');
            if (object(rule.scope)) {
                const s = rule.scope;
                if (s.kind === 'model') {
                    shape(s, ['kind', 'entity', 'include_subtypes'], [], p + '.scope');
                    if (typeof s.entity !== 'string' || !/^IFC[A-Z0-9]+$/.test(s.entity)) add('entity', p + '.scope.entity', 'Expected an uppercase IFC class identifier.');
                    bool(s.include_subtypes, p + '.scope.include_subtypes');
                } else {
                    shape(s, ['kind', 'specification_id'], [], p + '.scope'); choice(s.kind, ['ids-specification'], p + '.scope.kind');
                    id(s.specification_id, p + '.scope.specification_id');
                    if (!specificationIds.has(s.specification_id)) add('reference', p + '.scope', 'Specification is not in the IDS binding.');
                }
            } else add('scope', p + '.scope', 'Expected a scope.');
            const c = rule.check, q = p + '.check';
            if (!shape(c, ['type', 'version', 'parameters', 'on_missing'], ['target'], q)) return;
            choice(c.on_missing, ['fail', 'not_applicable'], q + '.on_missing');
            if (typeof c.type !== 'string' || !c.type.trim() || !Number.isSafeInteger(c.version) || c.version < 1) {
                add('check_version', q, 'Check type must be text and version a positive integer.'); return;
            }
            if (!types.includes(c.type) || c.version !== 1) { add('check_version', q, 'Unsupported check type/version.', 'unsupported'); return; }
            if (['Conditional', 'Orphan', 'ElevationAlignment'].includes(c.type)) {
                if (own(c, 'target')) add('target', q, 'This check has no outer target.');
            } else target(c.target, q + '.target');
            const params = c.parameters, z = q + '.parameters';
            if (!object(params)) { add('parameters', z, 'Expected parameters.'); return; }
            const keys = {
                Uniqueness: ['case_sensitive', 'trim_whitespace'], GuidUniqueness: ['comparison_scope'],
                Regex: ['dialect', 'source', 'flags', 'match'], ForbiddenValues: ['values', 'case_sensitive', 'trim_whitespace', 'match'],
                'Cross-Property': ['segments'], Conditional: ['when', 'then'], Orphan: ['relation'], ElevationAlignment: ['tolerance_below_m', 'tolerance_above_m']
            };
            shape(params, keys[c.type], [], z);
            if (['Uniqueness', 'ForbiddenValues'].includes(c.type)) { bool(params.case_sensitive, z + '.case_sensitive'); bool(params.trim_whitespace, z + '.trim_whitespace'); }
            if (c.type === 'GuidUniqueness') {
                choice(params.comparison_scope, ['selected', 'model'], z + '.comparison_scope');
                if (c.target?.kind !== 'attribute' || c.target?.name !== 'GlobalId') add('guid_target', q, 'GuidUniqueness requires GlobalId attribute.');
            }
            if (['GuidUniqueness', 'Orphan'].includes(c.type)) choice(c.on_missing, ['fail'], q + '.on_missing');
            if (c.type === 'Regex') {
                choice(params.dialect, ['ecmascript'], z + '.dialect'); text(params.source, z + '.source', true); text(params.flags, z + '.flags', true);
                choice(params.match, ['search', 'full'], z + '.match');
                if (typeof params.flags === 'string' && (!/^[imsu]*$/.test(params.flags) || new Set(params.flags).size !== params.flags.length)) add('flags', z, 'Unsupported or duplicate regex flags.');
                if (typeof params.source === 'string' && /^\/.+\/[a-z]*$/.test(params.source)) add('regex_delimiters', z, 'Use separate source and flags fields.');
                if (typeof params.source === 'string' && typeof params.flags === 'string') {
                    try { new RegExp(params.source, params.flags); } catch (error) { add('regex_syntax', z, error.message); }
                }
            }
            if (c.type === 'ForbiddenValues') {
                choice(params.match, ['exact', 'contains'], z + '.match');
                if (!Array.isArray(params.values) || !params.values.length || params.values.some(v => typeof v !== 'string')) add('values', z, 'Expected a nonempty array of strings.');
            }
            if (c.type === 'Conditional') { condition(params.when, z + '.when', false); condition(params.then, z + '.then', true); }
            if (c.type === 'Orphan') choice(params.relation, relations, z + '.relation');
            if (c.type === 'ElevationAlignment') keys[c.type].forEach(k => { if (typeof params[k] !== 'number' || !Number.isFinite(params[k]) || params[k] < 0) add('tolerance', z + '.' + k, 'Expected a finite nonnegative number in metres.'); });
            if (c.type === 'Cross-Property') {
                if (!Array.isArray(params.segments) || !params.segments.length) add('segments', z, 'Expected nonempty segments.');
                else params.segments.forEach((segment, n) => {
                    const sp = z + '.segments[' + n + ']';
                    if (!object(segment) || Object.keys(segment).length !== 1) { add('segment', sp, 'Expected exactly one segment kind.'); return; }
                    const key = Object.keys(segment)[0];
                    if (key === 'literal') text(segment.literal, sp, true);
                    else if (['digits', 'letters'].includes(key)) { if (!Number.isSafeInteger(segment[key]) || segment[key] < 1) add('count', sp, 'Expected a positive safe integer.'); }
                    else if (key === 'reference') {
                        if (shape(segment.reference, ['relation', 'target'], [], sp)) {
                            choice(segment.reference.relation, ['self', ...relations.filter(r => r !== 'system')], sp + '.relation'); target(segment.reference.target, sp + '.target');
                        }
                    } else add('segment', sp, 'Unknown segment kind.');
                });
            }
        });
        return issues;
    }

    // A migration review preserves semantics in a v0 profile; it is deliberately
    // not an executable v1 document. Ambiguous differences require resolution.
    function adaptLegacy(input, previous = null) {
        if (!object(input) || own(input, 'format') || own(input, 'format_version')) throw new Error('Versioned documents must not use the legacy adapter.');
        if (own(input, 'rules') && own(input, 'qcheck_custom_rules')) throw new Error('Use one QCheck collection.');
        if (!['rules', 'qcheck_custom_rules', 'standard_ids_rules'].some(k => own(input, k))) throw new Error('Unrecognised legacy ruleset.');
        for (const k of ['rules', 'qcheck_custom_rules', 'standard_ids_rules']) if (own(input, k) && (!Array.isArray(input[k]) || input[k].some(v => !object(v)))) throw new Error(k + ' must contain objects.');
        if (previous && JSON.stringify(previous.original) !== JSON.stringify(input)) throw new Error('Migration review does not match the original document.');
        const original = clone(input), normalized = clone(input), diagnostics = [];
        const collection = own(input, 'qcheck_custom_rules') ? 'qcheck_custom_rules' : 'rules';
        const rawRules = input[collection] || [];
        const rules = rawRules.map((raw, i) => {
            const row = clone(raw), p = '$.' + collection + '[' + i + ']';
            for (const [canonical, aliases] of Object.entries({ target_entity: ['entity'], expected_value: ['formula_or_pattern', 'formula'], check_type: ['checkType'], rule_id: ['ruleId'], target_pset: ['targetPset'], target_property: ['targetProperty'] })) {
                const present = [canonical, ...aliases].filter(k => own(row, k));
                if (present.some(k => row[k] !== row[present[0]])) throw new Error(p + ': conflicting aliases for ' + canonical);
                if (present.length) row[canonical] = row[present[0]];
                aliases.forEach(k => delete row[k]);
            }
            const ruleDiagnostics = [diagnostic('unsupported', 'migration_review_required', p, 'Legacy matching, missing-value and scope semantics need explicit review before v1 conversion.')];
            const known = ['rule_id', 'check_type', 'target_entity', 'target_pset', 'target_property', 'trigger_entity', 'trigger_pset', 'trigger_property', 'trigger_value', 'expected_value', 'severity', 'description', 'target_attribute', 'scope', 'forbidden_values', 'case_sensitive', 'trim_whitespace', 'match_mode', 'orphan_mode', 'tolerance_below', 'tolerance_above', 'storey_pattern'];
            Object.keys(row).filter(k => !known.includes(k)).forEach(k => ruleDiagnostics.push(diagnostic('unsupported', 'legacy_field', p + '.' + k, 'Unknown field retained; migration requires resolution.')));
            for (const k of ['check_type', 'target_entity', 'target_pset', 'target_property', 'expected_value', 'trigger_entity', 'trigger_pset', 'trigger_property', 'trigger_value', 'description']) {
                if (own(row, k) && typeof row[k] !== 'string') ruleDiagnostics.push(diagnostic('invalid', 'legacy_value', p + '.' + k, 'Expected legacy text; value retained for review.'));
            }
            for (const k of ['case_sensitive', 'trim_whitespace']) if (own(row, k) && typeof row[k] !== 'boolean') ruleDiagnostics.push(diagnostic('invalid', 'legacy_boolean', p + '.' + k, 'Expected a boolean.'));
            if (own(row, 'forbidden_values') && (!Array.isArray(row.forbidden_values) || row.forbidden_values.some(v => typeof v !== 'string'))) ruleDiagnostics.push(diagnostic('invalid', 'legacy_values', p, 'Expected forbidden values as strings.'));
            if (!types.includes(row.check_type)) ruleDiagnostics.push(diagnostic('unsupported', 'legacy_type', p, 'Unknown legacy check type retained.'));
            if (row.check_type === 'Conditional') ruleDiagnostics.push(diagnostic('unsupported', 'conditional_scope', p, 'IFCScope evaluates explicit same-object conditions with typed equality. Cross-object triggers and automatic v1 migration remain unsupported.'));
            if (row.check_type === 'ElevationAlignment') ruleDiagnostics.push(diagnostic('unsupported', 'legacy_elevation', p, 'Legacy height envelope is not v1 origin alignment.'));
            if (['Regex', 'Cross-Property'].includes(row.check_type)) {
                ruleDiagnostics.push(diagnostic('unsupported', 'legacy_dialect', p, 'Legacy pattern/shorthand requires equivalence review; flags are not discarded.'));
                if (row.check_type === 'Regex' && typeof row.expected_value === 'string') {
                    const slash = row.expected_value.match(/^\/([\s\S]*)\/([a-z]*)$/);
                    try { new RegExp(slash ? slash[1] : row.expected_value, slash ? slash[2] : ''); } catch (e) { ruleDiagnostics.push(diagnostic('invalid', 'regex_syntax', p, e.message)); }
                }
            }
            diagnostics.push(...ruleDiagnostics);
            return { id: previous?.rules[i]?.id || root.crypto.randomUUID(), legacy_id: row.rule_id ?? null, source: clone(raw), normalized: row, diagnostics: ruleDiagnostics };
        });
        if (own(normalized, collection)) normalized[collection] = rules.map(r => r.normalized);
        diagnostics.push(diagnostic('unsupported', 'consumer_incomplete', '$', 'Shipped IFCScope has incomplete IDS/QCheck coverage; loading is not compliance.'));
        const specifications = (input.standard_ids_rules || []).map((s, i) => ({ id: previous?.specifications[i]?.id || root.crypto.randomUUID(), legacy_id: s.spec_id ?? null, source: clone(s) }));
        return { format: 'liteaeco-qcheck-migration', format_version: '1.0', profile: 'legacy-v0', document_id: previous?.document_id || root.crypto.randomUUID(), original, normalized, specifications, rules, diagnostics, executable: false };
    }

    // Reopening an unchanged review retains IDs. Derived normalized values and
    // diagnostics are recomputed from the original, never trusted from a file.
    function reopenReview(review) {
        if (!object(review) || review.format !== 'liteaeco-qcheck-migration' || review.format_version !== '1.0' || review.profile !== 'legacy-v0' || review.executable !== false || !uuid.test(review.document_id || '') || !Array.isArray(review.rules)) throw new Error('Invalid migration review.');
        const raw = review.original?.qcheck_custom_rules || review.original?.rules || [];
        const ids = new Set();
        if (raw.length !== review.rules.length) throw new Error('Migration mapping length changed.');
        review.rules.forEach((r, i) => {
            if (!object(r) || !uuid.test(r.id || '') || ids.has(r.id) || JSON.stringify(r.source) !== JSON.stringify(raw[i])) throw new Error('Invalid migration rule mapping.');
            ids.add(r.id);
        });
        const originalSpecs = review.original?.standard_ids_rules || [];
        if (!Array.isArray(review.specifications) || review.specifications.length !== originalSpecs.length) throw new Error('Invalid specification mapping.');
        review.specifications.forEach((s, i) => {
            if (!object(s) || !uuid.test(s.id || '') || ids.has(s.id) || JSON.stringify(s.source) !== JSON.stringify(originalSpecs[i])) throw new Error('Invalid specification identity.');
            ids.add(s.id);
        });
        return adaptLegacy(review.original, review);
    }

    function inspect(input) {
        if (object(input) && input.format === 'liteaeco-qcheck-migration') {
            const migration = reopenReview(input);
            return { kind: 'migration-review', valid: !migration.diagnostics.some(d => d.status === 'invalid'), diagnostics: migration.diagnostics, migration, coverage_complete: false, manifest };
        }
        if (object(input) && (own(input, 'format') || own(input, 'format_version'))) {
            const diagnostics = validate(input);
            const valid = !diagnostics.length;
            if (valid) input.rules.forEach((r, i) => diagnostics.push(diagnostic(r.enabled ? 'not_applicable' : 'disabled', r.enabled ? 'execution_required' : 'disabled', '$.rules[' + i + ']', r.enabled ? 'Supported by IFCScope. Load the model and any bound IDS to obtain execution results.' : 'Rule is disabled.')));
            if (valid && input.ids_binding) diagnostics.push(diagnostic('error', 'binding_pending', '$.ids_binding', 'Referenced IDS bytes and identifiers have not been verified.'));
            return { kind: 'v1', valid, diagnostics, coverage_complete: false, manifest };
        }
        const migration = adaptLegacy(input);
        return { kind: 'legacy', valid: !migration.diagnostics.some(d => d.status === 'invalid'), diagnostics: migration.diagnostics, migration, coverage_complete: false, manifest };
    }

    // Validate the exact supplied bytes and referenced identifiers; never fetch.
    async function verifyBinding(document, bytes) {
        if (validate(document).length) return [diagnostic('invalid', 'binding_document', '$', 'Validate the companion before resolving its binding.')];
        if (!document.ids_binding) return [];
        if (!bytes) return [diagnostic('error', 'binding_missing', '$.ids_binding', 'Select the referenced IDS file.')];
        const hash = Array.from(new Uint8Array(await root.crypto.subtle.digest('SHA-256', bytes)), b => b.toString(16).padStart(2, '0')).join('');
        if (hash !== document.ids_binding.sha256) return [diagnostic('error', 'binding_hash', '$.ids_binding', 'IDS bytes do not match the binding.')];
        const xml = new root.DOMParser().parseFromString(new TextDecoder('utf-8', { fatal: true }).decode(bytes), 'application/xml');
        if (xml.querySelector('parsererror') || xml.documentElement.localName !== 'ids' || xml.documentElement.namespaceURI !== 'http://standards.buildingsmart.org/IDS') return [diagnostic('invalid', 'binding_xml', '$.ids_binding', 'Expected an IDS XML document.')];
        const specs = Array.from(xml.getElementsByTagNameNS('http://standards.buildingsmart.org/IDS', 'specification'));
        return document.ids_binding.specifications.filter(s => specs.filter(el => el.getAttribute('identifier') === s.identifier).length !== 1).map(s => diagnostic('error', 'binding_identifier', s.id, 'Missing or ambiguous IDS specification identifier.'));
    }
    const api = { validate, adaptLegacy, reopenReview, inspect, verifyBinding, manifest };
    // Vite may wrap this dual-use file as CommonJS. Publish the browser/worker
    // global in either case so side-effect imports have the same contract.
    root.IDSQCheckContract = Object.freeze(api);
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(globalThis);
