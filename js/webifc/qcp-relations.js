// Order-independent relationship indexes. Preserve damaged or ambiguous edges
// as diagnostics rather than turning them into absence or choosing a parent.
import { parseArgs, refId, refList, unquote } from "./qcp-ifctext.js";
import ifc2x3 from "../vendor/ids-engine/schema/ifc2x3.json" with { type: "json" };
import ifc4 from "../vendor/ids-engine/schema/ifc4.json" with { type: "json" };
import ifc4x3 from "../vendor/ids-engine/schema/ifc4x3.json" with { type: "json" };

const rootClasses = new Set();
const ancestors = new Map();
for (const schema of [ifc2x3, ifc4, ifc4x3]) {
  for (const name of Object.keys(schema.entities)) {
    let current = name;
    const chain = ancestors.get(name) || new Set();
    while (current) { chain.add(current); current = schema.entities[current]?.super; }
    ancestors.set(name,chain);
    if (chain.has("IFCROOT")) rootClasses.add(name);
  }
}
export const isAClass = (name,base) => ancestors.get(String(name).toUpperCase())?.has(base) || false;
export const isRootClass = name => rootClasses.has(String(name).toUpperCase());
// STEP value helpers live in qcp-ifctext.js (no schema load); re-exported
// here so existing importers keep working
export { refId, refList, unquote };
// Legacy QCheck rows: a rule written for a class also applies to its
// subtypes (IFCWALL reaches IFCWALLSTANDARDCASE), like v1 rules with
// include_subtypes. Names unknown to the schemas still match themselves.
export function appliesToClass(rule, className) {
  const selected = String(rule.entity || "").toUpperCase();
  if (!selected) return false;
  if (selected === "IFCROOT") return isRootClass(className);
  const cls = String(className).toUpperCase();
  return selected === cls || isAClass(cls, selected);
}

// Rule classes of a class-keyed rule map that apply to one IFC class, the
// class itself first, then its supertypes. Exact class only unless
// includeSubtypes (Elementplan sheets); IDS-derived rules stay exact, as the
// IDS 1.0 entity facet does not match subtypes.
export function ruleClassesFor(rulesByClass, className, includeSubtypes = false) {
  if (!rulesByClass) return [];
  const cls = String(className).toUpperCase();
  const chain = includeSubtypes ? [...(ancestors.get(cls) || [cls])] : [cls];
  return chain.filter((name) => rulesByClass[name]);
}

// The rules of ruleClassesFor() merged per property set; the most specific
// class wins when two classes define the same property. Null when none apply.
export function rulesForClass(rulesByClass, className, includeSubtypes = false) {
  const classes = ruleClassesFor(rulesByClass, className, includeSubtypes);
  if (!classes.length) return null;
  const merged = {};
  for (const name of classes.reverse()) {
    for (const [pset, props] of Object.entries(rulesByClass[name])) merged[pset] = { ...(merged[pset] || {}), ...props };
  }
  return merged;
}

export function relationshipIndex(entities) {
  const argsCache = new Map();
  const argsOf = id => {
    if (!argsCache.has(id)) argsCache.set(id, entities.has(id) ? parseArgs(entities.get(id).argsString) : []);
    return argsCache.get(id);
  };
  const edges = Object.fromEntries(["spatial","hierarchical","fill","void","system"].map(k => [k,new Map()]));
  const add = (kind, child, parent) => {
    if (child == null) return;
    if (!edges[kind].has(child)) edges[kind].set(child,new Set());
    edges[kind].get(child).add(parent);
  };
  const globalIds = new Map(), storeys = new Map();
  for (const [id,entity] of entities) {
    const a = argsOf(id);
    if (isRootClass(entity.type)) globalIds.set(id,unquote(a[0]));
    if (entity.type === "IFCBUILDINGSTOREY") storeys.set(id,{name:unquote(a[2]) || `Storey #${id}`});
    if (entity.type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") for (const child of refList(a[4])) add("spatial",child,refId(a[5]));
    if (entity.type === "IFCRELAGGREGATES") for (const child of refList(a[5])) add("hierarchical",child,refId(a[4]));
    if (entity.type === "IFCRELFILLSELEMENT") add("fill",refId(a[5]),refId(a[4]));
    if (entity.type === "IFCRELVOIDSELEMENT") add("void",refId(a[5]),refId(a[4]));
    if (entity.type === "IFCRELASSIGNSTOGROUP") {
      const parent = refId(a[6]), type = entities.get(parent)?.type;
      // Ordinary groups are not systems. Dangling references remain errors.
      if (!type || isAClass(type,"IFCSYSTEM"))
        for (const child of refList(a[4])) add("system",child,parent);
    }
  }
  const failure = message => ({status:"error",message});
  const direct = (kind,id,multiple=false) => {
    const values = edges[kind].get(id);
    if (!values?.size) return {missing:true};
    if ([...values].some(parent => !entities.has(parent))) return failure("Relationship has an unresolved reference.");
    if (!multiple && values.size !== 1) return failure("Relationship has multiple possible parents.");
    return {id:[...values][0],ids:[...values]};
  };
  const resolveRelation = (kind,id) => {
    id = Number(id);
    if (kind === "hosting" || kind === "host") {
      const seen=new Set([id]);
      let current=id, first=null;
      while (true) {
        const opening = direct("fill",current);
        if (opening.status) return opening;
        if (opening.missing) return first || opening;
        if (entities.get(opening.id)?.type !== "IFCOPENINGELEMENT") return failure("Host chain does not reference an opening.");
        const host = direct("void",opening.id);
        if (host.status) return host;
        if (host.missing) return failure("Opening has no host relationship.");
        if (!isAClass(entities.get(host.id)?.type,"IFCELEMENT")) return failure("Opening host is not an IFC element.");
        if (seen.has(host.id) || host.id === opening.id) return failure("Host relationship is cyclic.");
        if (seen.size >= 256) return {status:"unsupported",message:"Host traversal limit reached."};
        seen.add(host.id); first ||= host; current=host.id;
      }
    }
    kind = ({contained_in:"spatial",aggregated_in:"hierarchical"})[kind] || kind;
    if (!edges[kind]) return {status:"unsupported",message:"Unsupported relationship."};
    const first = direct(kind,id,kind === "system");
    if (first.status || first.missing || kind === "system") return first;
    if (kind === "spatial" && !isAClass(entities.get(first.id)?.type,"IFCSPATIALELEMENT") && !isAClass(entities.get(first.id)?.type,"IFCSPATIALSTRUCTUREELEMENT")) return failure("Container is not a spatial element.");
    const seen = new Set([id]);
    let current = first;
    while (!current.missing) {
      if (current.status) return current;
      if (seen.has(current.id)) return failure("Relationship is cyclic.");
      if (seen.size >= 256) return {status:"unsupported",message:"Relationship traversal limit reached."};
      seen.add(current.id);
      current = direct(kind,current.id);
    }
    return first;
  };
  const spatialContainer = new Map(), aggregationParent = new Map(), hostingParent = new Map(), systemAssignments = new Map();
  for (const id of entities.keys()) {
    for (const [kind,map] of [["spatial",spatialContainer],["hierarchical",aggregationParent],["hosting",hostingParent],["system",systemAssignments]]) {
      const result = resolveRelation(kind,id);
      if (result.id != null && !result.status) map.set(id,kind === "spatial" ? {storeyId:result.id,storeyName:unquote(argsOf(result.id)[2])} : result.id);
    }
  }
  return {argsCache,argsOf,resolveRelation,globalIds,storeys,spatialContainer,aggregationParent,hostingParent,systemAssignments};
}
