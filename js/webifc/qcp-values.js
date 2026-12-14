// QCheck value lookup is shared by counts and execution. Legacy names remain
// case-insensitive; duplicate candidates are an error rather than first-match.
import { parseArgs, extractPropertyValue, decodeIfcString } from "./qcp-ifctext.js";

// Keep typed audit evidence alongside display strings. Do not change the shared
// IFC table/extractor's public string API, which other apps also consume.
export function typedPropertyEntries(pset,name,entities) {
  const a=parseArgs(pset.argsString), list=a[pset.type === "IFCPROPERTYSET" ? 4 : 5] || "";
  return [...list.matchAll(/#(\d+)/g)].flatMap(match=>{
    const property=entities.get(Number(match[1]));
    if (!property) return [];
    const p=parseArgs(property.argsString);
    const raw=property.type === "IFCPROPERTYSINGLEVALUE" ? p[2] : /^IFCQUANTITY(LENGTH|AREA|VOLUME|COUNT|WEIGHT|TIME|NUMBER)$/.test(property.type) ? p[3] : undefined;
    if (raw === undefined) return [];
    const key=`${name}:::${decodeIfcString(p[0].replace(/^'|'$/g,""))}`;
    const inner=raw.replace(/^[A-Z0-9_]+\((.*)\)$/,"$1");
    let value=extractPropertyValue(raw);
    if (raw === "$" || raw === "*") value=null;
    else if (inner === ".T." || inner === ".F.") value=inner === ".T.";
    else if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?$/i.test(inner)) value=Number(inner);
    return [{key,value,display:extractPropertyValue(raw)}];
  });
}

// Grid strings retain the original IFC scalar type. Invalid text is left text
// so a typed Conditional cannot succeed through numeric-prefix coercion.
export function overlayProperty(element,key,value) {
  const original=Object.keys(element.props).find(k=>k.toUpperCase() === key.toUpperCase()) || key;
  const previous=element.typedProps?.[original];
  let typed=value;
  if (typeof previous === "boolean" && [".T.",".F.","true","false"].includes(value)) typed=value === ".T." || value === "true";
  if (typeof previous === "number" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?$/i.test(String(value))) typed=Number(value);
  if (previous === null && value === element.props[original]) typed=null;
  element.props[original]=value;
  (element.typedProps ||= {})[original]=typed;
}

export function resolveProperty(element,pset,name) {
  const matches = Object.keys(element?.props || {}).filter(key => {
    const [set,property] = key.split(":::");
    return property?.toUpperCase() === String(name || "").toUpperCase() && (!pset || set.toUpperCase() === String(pset).toUpperCase());
  });
  if (matches.length > 1 || matches.some(key=>element.ambiguousProps?.has(key.toUpperCase()))) return {status:"error",message:"Property reference has multiple matching values."};
  if (!matches.length) return {missing:true};
  const key=matches[0];
  const value=Object.hasOwn(element.typedProps || {},key) ? element.typedProps[key] : element.props[key];
  return {key,value,missing:value == null};
}

function referenceValue(token,elId,ctx) {
  const parts=token.split(".").map(s=>s.trim());
  const relation=["self","contained_in","aggregated_in","host"].includes(parts[0]) ? parts.shift() : "self";
  if (!parts.length || parts.length > 2 || parts.some(p=>!p)) return {status:"invalid",message:"Invalid cross-property reference."};
  let id=Number(elId);
  if (relation !== "self") {
    const resolved=ctx.relIndex?.resolveRelation?.(relation,id);
    if (!resolved) return {status:"error",message:"Relationship index is unavailable."};
    if (resolved.status) return resolved;
    if (resolved.missing) return {status:"error",message:"Referenced relationship is missing."};
    id=resolved.id;
  }
  const property=resolveProperty(ctx.elData[id],parts.length === 2 ? parts[0] : "",parts.at(-1));
  if (property.status) return property;
  if (property.missing) return {status:"error",message:"Referenced property is missing or unresolved."};
  if (typeof property.value !== "string") return {status:"error",message:"Cross-property references require text values."};
  return property;
}

// Compile only fixed-width digit/letter masks and escaped literals. Resolve
// references after tokenizing so imported text can never become executable
// regex syntax or a second template. Full-value matching includes newlines.
export function validateCrossProperty(formula) {
  if (typeof formula !== "string") return {status:"invalid",message:"Cross-property formula must be text."};
  if (formula.length > 512) return {status:"unsupported",message:"Cross-property evaluation limit reached."};
  for (let i=0;i<formula.length;i++) {
    if (formula[i] === "{") {
      const token=formula.slice(i).match(/^\{([^{}]+)\}/);
      if (!token) return {status:"invalid",message:"Unclosed cross-property reference."};
      const parts=token[1].split(".").map(s=>s.trim());
      if (["self","contained_in","aggregated_in","host"].includes(parts[0])) parts.shift();
      if (!parts.length || parts.length > 2 || parts.some(p=>!p)) return {status:"invalid",message:"Invalid cross-property reference."};
      i+=token[0].length-1;
    } else if (formula[i] === "[") {
      const mask=formula.slice(i).match(/^\[(0+|a+|A+)\]/);
      if (!mask) return {status:"unsupported",message:"Cross-property supports fixed digit or letter masks only."};
      i+=mask[0].length-1;
    } else if (formula[i] === "}") return {status:"invalid",message:"Unexpected closing reference brace."};
  }
  return null;
}

export function crossPropertyMatch(formula,value,elId,ctx) {
  const issue=validateCrossProperty(formula);
  if (issue) return issue;
  if (String(value ?? "").length > 4096) return {status:"unsupported",message:"Cross-property evaluation limit reached."};
  let pattern="", position=0;
  const escape = text => text.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
  while (position < formula.length) {
    const remaining=formula.slice(position);
    if (remaining[0] === "{") {
      const token=remaining.match(/^\{([^{}]+)\}/);
      if (!token) return {status:"invalid",message:"Unclosed cross-property reference."};
      const source=referenceValue(token[1],elId,ctx);
      if (source.status) return source;
      if (source.value.length > 4096) return {status:"unsupported",message:"Referenced value exceeds the evaluation limit."};
      pattern+=escape(source.value);position+=token[0].length;
    } else if (remaining[0] === "[") {
      const mask=remaining.match(/^\[(0+|a+|A+)\]/);
      if (!mask) return {status:"unsupported",message:"Cross-property supports fixed digit or letter masks only."};
      pattern+=(mask[1][0] === "0" ? "[0-9]" : "[A-Za-z]")+`{${mask[1].length}}`;position+=mask[0].length;
    } else {
      pattern+=escape(remaining[0]);position++;
    }
  }
  if (pattern.length > 16384) return {status:"unsupported",message:"Expanded formula exceeds the evaluation limit."};
  if (typeof value !== "string") return {matched:false};
  const match=new RegExp(pattern).exec(value);
  return {matched:!!match && match.index === 0 && match[0].length === value.length};
}
