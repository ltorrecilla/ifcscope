import {standardDocument} from "./qcp-ids-document.js";

export function idsDiagnostic(ruleSet, status, message) {
  return {specifications: (ruleSet?.specifications || []).map(s => ({key:s.key,id:s.id,name:s.name,presence:s.presence,selected:0,status,presence_status:"not_applicable",coverage_complete:false,issues:[message],entities:[]}))};
}

// One cancellable evaluation per controller. Replaced runs settle, and cannot
// publish stale results. Workers hold no user files beyond their request lifetime.
export class IdsSession {
  constructor(workerFactory = () => new Worker(new URL("./qcp-ids-worker.js", import.meta.url), {type:"module"}), timeoutMs = 30000) {
    this.workerFactory = workerFactory; this.timeoutMs = timeoutMs; this.cancel = null;
  }
  dispose() { this.cancel?.(); }
  async evaluate(ruleSet, ifc, schema) {
    this.dispose();
    let xml;
    try { xml = standardDocument(ruleSet, schema); }
    catch (error) { return idsDiagnostic(ruleSet,"unsupported",error.message); }
    return new Promise(resolve => {
      let worker, timer, finished = false;
      const finish = result => {
        if (finished) return; finished = true; clearTimeout(timer); worker?.terminate();
        if (this.cancel === cancel) this.cancel = null;
        resolve(result);
      };
      const cancel = () => finish(idsDiagnostic(ruleSet,"error","IDS evaluation was replaced or cancelled."));
      this.cancel = cancel;
      try {
        worker = this.workerFactory();
        timer = setTimeout(() => finish(idsDiagnostic(ruleSet,"error","IDS evaluation exceeded the 30-second execution limit.")),this.timeoutMs);
        worker.onmessage = ({data}) => {
          const result = data.error ? idsDiagnostic(ruleSet,"invalid",data.error) : data.result;
          if (!ruleSet.idsXml) result.specifications.forEach((spec, index) => {
            const raw = ruleSet.specifications[index].original;
            if (!raw.ifc_version && !raw.ifcVersion) {
              const fallback = "Legacy rules omit the IFC version; evaluated using {schema}.";
              const message = typeof globalThis.t === "function" ? globalThis.t("qcpIdsLegacyVersion", fallback, {schema: schema || "IFC4"}) : fallback.replace("{schema}",schema || "IFC4");
              (spec.warnings ||= []).push(message);
            }
          });
          finish(result);
        };
        worker.onerror = event => { event.preventDefault?.(); finish(idsDiagnostic(ruleSet,"error",event.message || "IDS worker failed.")); };
        worker.postMessage({xml,ifc,identities:ruleSet.specifications.map(({key,id})=>({key,id}))});
      } catch (error) { finish(idsDiagnostic(ruleSet,"error",error.message)); }
    });
  }
}
