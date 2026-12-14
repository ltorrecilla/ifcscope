// Lightweight presentation/diagnostics shared by the UI and worker. No model
// parser or evaluator is imported into the main thread through this adapter.
export function companionDiagnostic(document,status,message) {
  return {document_id:document?.document_id || null,coverage_complete:false,rules:(Array.isArray(document?.rules) ? document.rules : []).filter(rule=>rule && typeof rule === "object").map(rule=>({document_id:document.document_id,rule_id:rule.id,name:rule.name,severity:rule.severity,status:rule.enabled === false ? "disabled" : status,reason_code:"execution",message,coverage_complete:rule.enabled === false,selected:0,passed:0,failed:0,not_applicable:0,entities:[]}))};
}
export function companionSummary(document,evaluation) {
  const report=evaluation || companionDiagnostic(document,"error","Companion evaluation is pending.");
  const out={active:true,score:null,coverage_complete:report.coverage_complete,diagnostics:[],ruleResults:report.rules,totalChecks:0,errors:0,warnings:0,infos:0,orphanCount:0,elevCount:0,missingPsets:new Set(),issues:new Set(),spatialIssues:new Set(),classMetrics:{}};
  for(const rule of report.rules){
    if (["disabled","not_applicable"].includes(rule.status)) out.issues.add(`${rule.name}: ${rule.status}.`);
    out.totalChecks+=rule.passed+rule.failed;
    out[rule.severity === "warning" ? "warnings" : rule.severity === "info" ? "infos" : "errors"]+=rule.failed;
    if(!rule.coverage_complete){out.diagnostics.push(rule);out.issues.add(`${rule.name}: ${rule.status}. ${rule.message}`);}
    for(const entity of rule.entities || [])if(!["pass","not_applicable"].includes(entity.status))out.issues.add(`${rule.name}: #${entity.express_id} ${entity.status}. ${entity.message}`);
  }
  out.evaluated_score=out.totalChecks ? Math.round(100*(out.totalChecks-out.errors-out.warnings-out.infos)/out.totalChecks) : null;
  out.score=out.coverage_complete ? out.evaluated_score : null;
  return out;
}
