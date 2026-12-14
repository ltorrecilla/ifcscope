// Versioned companion execution. Runs only in a disposable worker. The canonical
// structural contract is mirrored from IDS Builder by the maintained build.
import "../ids/ids-qcheck-contract.js";
import {createIdsModel, checkStandardIds, idsTypeContext} from "./qcp-ids-engine.js";
import {parseIds, applies, PropertyFacet} from "../vendor/ids-engine/ids.mjs";
import {parseXml, kid, kids} from "../vendor/ids-engine/xml.mjs";
import {parseIfc} from "./qcp-ifctext.js";
import {buildRelIndex} from "./qcp-relindex.js";
import {originAlignment} from "./qcp-placement.js";
import {companionDiagnostic} from "./qcp-companion-result.js";

const issue=(status,code,message)=>({status,reason_code:code,message});
const failure=message=>issue("error","value_resolution",message);
const missing=check=>issue(check.on_missing === "fail" ? "fail" : "not_applicable","missing","Required value or relationship is missing.");
const outcome=(pass,message="",value)=>({...issue(pass ? "pass" : "fail",pass ? "satisfied" : "violated",message),observed:value});
const scalar=value=>{
  if (value == null || value?.derived) return {missing:true};
  if (value?.typed) return scalar(value.value);
  if (value?.enum) return {value:value.enum};
  if (["string","boolean"].includes(typeof value) || typeof value === "number" && Number.isFinite(value)) return {value};
  return issue("unsupported","scalar_type","Only finite scalar IFC values are supported.");
};

// Occurrence values override inherited type values by exact set/property name.
// Duplicate definitions at the same level remain ambiguous, even when equal.
function targetValue(model,entity,target) {
  if (!entity) return failure("Referenced IFC object is unavailable.");
  if (target.kind === "attribute") return scalar(model.attr(entity,target.name));
  const fromSets=sets=>{
    const matches=[];
    for (const set of sets) {
      if (model.attr(set,"Name") !== target.pset) continue;
      const list=set.type === "IFCELEMENTQUANTITY" ? "Quantities" : "HasProperties";
      if (!["IFCPROPERTYSET","IFCELEMENTQUANTITY"].includes(set.type)) return issue("unsupported","property_set","Unsupported property-set representation.");
      for (const property of model.refs(set,list)) if (model.attr(property,"Name") === target.name) matches.push(property);
    }
    const unique=[...new Map(matches.map(p=>[p.id,p])).values()];
    if (unique.length > 1) return failure("Multiple properties match the exact target.");
    if (!unique.length) return {missing:true};
    const values=PropertyFacet.prototype.values.call({},model,unique[0]);
    if (values.unsupported || values.bounded) return issue("unsupported","property_value","Unsupported property value representation.");
    if (values.values.length > 1) return failure("Property has multiple values; a scalar target is required.");
    return scalar(values.values[0]?.v);
  };
  const own=[...(model.psetRels.get(entity.id) || []),...model.refs(entity,"HasPropertySets")];
  const occurrence=fromSets(own);
  // A defined-but-null occurrence overrides inherited values too.
  const hasOwn=own.some(set=>model.attr(set,"Name") === target.pset && model.refs(set,set.type === "IFCELEMENTQUANTITY" ? "Quantities" : "HasProperties").some(p=>model.attr(p,"Name") === target.name));
  if (!occurrence.missing || hasOwn) return occurrence;
  if (model.companionTypeIssues.has(entity.id)) return failure("Inherited target has an ambiguous or broken type assignment.");
  const type=model.typeOf.get(entity.id);
  return type ? fromSets(model.refs(type,"HasPropertySets")) : occurrence;
}

export async function evaluateCompanion(document,ifc,idsBytes=null,modelId="selected-model") {
  const problems=globalThis.IDSQCheckContract.validate(document);
  if (problems.length) return companionDiagnostic(document,problems.some(p=>p.status === "invalid") ? "invalid" : "unsupported",problems.map(p=>`${p.path}: ${p.message}`).join("; "));
  if (document.rules.length > 1000) return companionDiagnostic(document,"unsupported","Companion exceeds the 1,000-rule limit.");
  let model,relations;
  try {
    model=createIdsModel(ifc);
    // The standard engine's type index is singular. Companion scalar lookup
    // must not silently choose the last of several type assignments.
    const assignments = new Map(); model.companionTypeIssues = new Set();
    for (const relation of model.byType.get("IFCRELDEFINESBYTYPE") || []) {
      const type = model.get(model.attr(relation,"RelatingType"));
      for (const object of model.refs(relation,"RelatedObjects")) {
        if (!type || assignments.has(object.id) && assignments.get(object.id) !== type.id) model.companionTypeIssues.add(object.id);
        assignments.set(object.id,type?.id);
      }
    }
    if (model.parseErrors.length) return companionDiagnostic(document,"error",model.parseErrors.join("; "));
    if (document.rules.some(r=>["Orphan","ElevationAlignment","Cross-Property"].includes(r.check.type))) relations=buildRelIndex(parseIfc(ifc).entities);
  } catch(error) { return companionDiagnostic(document,"error",error.message); }
  const populations=new Map();let bindingIssue=null;
  if (document.ids_binding) {
    try {
      if (!idsBytes) throw new Error("The referenced IDS file has not been supplied.");
      const digest=[...new Uint8Array(await crypto.subtle.digest("SHA-256",idsBytes))].map(n=>n.toString(16).padStart(2,"0")).join("");
      if (digest !== document.ids_binding.sha256) throw new Error("IDS bytes do not match the companion binding.");
      const xml=new TextDecoder("utf-8",{fatal:true}).decode(idsBytes);
      const parsed=parseIds(xml), nodes=kids(kid(parseXml(xml),"specifications"),"specification");
      const standard=checkStandardIds(xml,ifc);
      for (const link of document.ids_binding.specifications) {
        const indexes=nodes.flatMap((node,index)=>node.attrs.identifier === link.identifier ? [index] : []);
        if (indexes.length !== 1) { populations.set(link.id,failure("Missing or ambiguous IDS specification identifier.")); continue; }
        const index=indexes[0];
        if (!standard.specifications[index]?.coverage_complete) populations.set(link.id,failure("Referenced IDS specification cannot be fully evaluated."));
        else populations.set(link.id,{entities:applies(parsed.specs[index],model,idsTypeContext)});
      }
    } catch(error) { bindingIssue=issue("error","ids_binding",error.message); }
  }
  const report={document_id:document.document_id,revision:document.revision,model_id:modelId,coverage_complete:true,rules:[]};
  let total=0;
  for (const rule of document.rules) {
    const result={document_id:document.document_id,rule_id:rule.id,name:rule.name,severity:rule.severity,status:"not_applicable",reason_code:"empty_population",message:"",coverage_complete:true,selected:0,passed:0,failed:0,not_applicable:0,entities:[]};
    report.rules.push(result);
    if (!rule.enabled) { result.status="disabled";result.reason_code="disabled";continue; }
    let selected,blocked=null;
    if (rule.scope.kind === "ids-specification") {
      const population=populations.get(rule.scope.specification_id);
      blocked=bindingIssue || population?.status && population || !population && failure("IDS population is unavailable.");
      selected=population?.entities || [];
    } else {
      if (!model.schema.has(rule.scope.entity)) blocked=issue("unsupported","ifc_class","Unknown IFC class for this model schema.");
      selected=rule.scope.include_subtypes ? model.ofKind(rule.scope.entity) : model.byType.get(rule.scope.entity) || [];
    }
    total+=selected.length;
    if (total > 100000) blocked=issue("unsupported","result_limit","Companion exceeds 100,000 object/rule matches.");
    if (blocked) { Object.assign(result,blocked,{coverage_complete:false});report.coverage_complete=false;continue; }
    const check=rule.check,p=check.parameters;
    let regex=null;
    if (check.type === "Regex") {
      if (p.source.length > 4096) blocked=issue("unsupported","regex_limit","Regex exceeds 4,096 characters.");
      else regex=new RegExp(p.match === "full" ? `^(?:${p.source})(?![\\s\\S])` : p.source,p.flags);
    }
    if (check.type === "Cross-Property" && (p.segments.length > 256 || p.segments.some(s=>(s.digits || s.letters || 0)>4096))) blocked=issue("unsupported","template_limit","Cross-property segment limit exceeded.");
    if (blocked) {Object.assign(result,blocked,{coverage_complete:false});report.coverage_complete=false;continue;}
    const read=(entity,target)=>targetValue(model,entity,target);
    const counts=new Map(), normalize=value=>p.case_sensitive ? (p.trim_whitespace ? value.trim() : value) : (p.trim_whitespace ? value.trim() : value).toLowerCase();
    if (["Uniqueness","GuidUniqueness"].includes(check.type)) {
      const members=check.type === "GuidUniqueness" && p.comparison_scope === "model" ? model.ofKind("IFCROOT") : selected;
      for (const entity of members) {const value=read(entity,check.target);if (!value.status && !value.missing && typeof value.value === "string") {const key=check.type === "Uniqueness" ? normalize(value.value) : value.value;counts.set(key,(counts.get(key)||0)+1);}}
    }
    for (const entity of selected) {
      let verdict;
      const relation=(name,id=entity.id)=>relations?.resolveRelation(name,id) || failure("Relationship index is unavailable.");
      const consume=value=>value.status ? value : value.missing ? missing(check) : null;
      const target=check.target ? read(entity,check.target) : null;
      if (target && (target.status || target.missing)) verdict=consume(target);
      else if (check.type === "Conditional") {
        const trigger=read(entity,p.when.target);
        if (trigger.status) verdict=trigger;
        else if (trigger.missing || trigger.value !== p.when.equals) verdict=issue("not_applicable","condition_false","Condition is not met.");
        else {const consequent=read(entity,p.then.target);verdict=consume(consequent) || outcome(p.then.exists === true || consequent.value === p.then.equals,"Conditional target comparison.",consequent.value);}
      } else if (check.type === "Orphan") {
        const resolved=relation(p.relation);verdict=resolved.status ? resolved : outcome(!resolved.missing,"Relationship existence.");
      } else if (check.type === "ElevationAlignment") {
        const container=relation("contained_in");
        if (container.status) verdict=container;
        else if (container.missing) verdict=missing(check);
        else if (model.entities.get(container.id)?.type !== "IFCBUILDINGSTOREY") verdict=issue("unsupported","storey_container","Origin alignment requires a direct building-storey container.");
        else {const value=originAlignment(entity.id,container.id,relations,p.tolerance_below_m,p.tolerance_above_m);verdict=consume(value) || outcome(!value.failed,"Origin elevation difference in metres.",value.delta);}
      } else if (typeof target.value !== "string") verdict=outcome(false,"This check requires a text value.",target.value);
      else if (check.type === "Uniqueness") verdict=outcome(counts.get(normalize(target.value)) === 1,"Uniqueness within this rule's selected population.",target.value);
      else if (check.type === "GuidUniqueness") verdict=outcome(/^[0-3][0-9A-Za-z_$]{21}$/.test(target.value) && counts.get(target.value) === 1,"GlobalId validity and uniqueness.",target.value);
      else if (check.type === "ForbiddenValues") {const value=normalize(target.value);verdict=outcome(!p.values.some(v=>p.match === "contains" ? value.includes(normalize(v)) : value === normalize(v)),"Forbidden value comparison.",target.value);}
      else if (check.type === "Regex") {
        if (target.value.length > 65536) verdict=issue("unsupported","value_limit","Regex input exceeds 65,536 characters.");
        else {const match=regex.exec(target.value);verdict=outcome(!!match && (p.match === "search" || match.index === 0 && match[0].length === target.value.length),"Regular-expression comparison.",target.value);}
      } else if (check.type === "Cross-Property") {
        let pattern="";
        const escape=s=>s.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
        for (const segment of p.segments) {
          if (Object.hasOwn(segment,"literal")) pattern+=escape(segment.literal);
          else if (segment.digits || segment.letters) pattern+=(segment.digits ? "[0-9]" : "[A-Za-z]")+`{${segment.digits || segment.letters}}`;
          else {
            const ref=segment.reference, resolved=ref.relation === "self" ? {id:entity.id} : relation(ref.relation);
            if (resolved.status || resolved.missing) {verdict=consume(resolved);break;}
            const value=read(model.entities.get(resolved.id),ref.target);
            verdict=consume(value);if(verdict)break;
            if(typeof value.value !== "string"){verdict=outcome(false,"Referenced value must be text.",value.value);break;}
            pattern+=escape(value.value);
          }
          if(pattern.length>16384){verdict=issue("unsupported","template_limit","Expanded template exceeds 16,384 characters.");break;}
        }
        if(!verdict){const match=target.value.length<=65536 ? new RegExp(pattern).exec(target.value) : null;verdict=target.value.length>65536 ? issue("unsupported","value_limit","Template input exceeds 65,536 characters.") : outcome(!!match && match.index===0 && match[0].length===target.value.length,"Cross-property comparison.",target.value);}
      }
      verdict ||= issue("unsupported","check_type","Unsupported check type.");
      // Relationship helpers use `message`; normalize their codes here.
      verdict.reason_code ||= "relationship";
      const targetKey=check.target ? check.target.kind === "attribute" ? `Attributes:::${check.target.name}` : `${check.target.pset}:::${check.target.name}` : check.type === "Conditional" ? p.then.target.kind === "attribute" ? `Attributes:::${p.then.target.name}` : `${p.then.target.pset}:::${p.then.target.name}` : "_globalId";
      result.entities.push({model_id:modelId,express_id:entity.id,global_id:model.attr(entity,"GlobalId") || null,target:targetKey,...verdict});
      result.selected++;
      if (verdict.status === "pass") result.passed++;
      else if(verdict.status === "fail") result.failed++;
      else if(verdict.status === "not_applicable") result.not_applicable++;
      else {result.coverage_complete=false;result.status=verdict.status;result.message=verdict.message;report.coverage_complete=false;}
    }
    if(result.coverage_complete) result.status=result.failed ? "fail" : result.passed ? "pass" : "not_applicable";
    result.reason_code=result.coverage_complete ? result.status : "incomplete";
  }
  return report;
}
