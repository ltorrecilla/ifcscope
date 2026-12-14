import {companionDiagnostic} from "./qcp-companion-result.js";

// One replaceable companion run. Timeout/error/cancellation terminate the worker
// and settle its caller; stale completions cannot overwrite a newer model/run.
export class CompanionSession {
  constructor(factory=()=>new Worker(new URL("./qcp-companion-worker.js",import.meta.url),{type:"module"}),timeout=30000) {
    this.factory=factory;this.timeout=timeout;this.cancel=null;
  }
  dispose(){this.cancel?.();}
  evaluate(document,ifc,idsBytes,modelId){
    this.dispose();
    return new Promise(resolve=>{
      let worker,timer,done=false;
      const finish=result=>{if(done)return;done=true;clearTimeout(timer);worker?.terminate();if(this.cancel===cancel)this.cancel=null;resolve(result);};
      const fail=message=>finish(companionDiagnostic(document,"error",message));
      const cancel=()=>fail("Companion evaluation was replaced or cancelled.");this.cancel=cancel;
      try {
        worker=this.factory();timer=setTimeout(()=>fail("Companion evaluation exceeded the execution limit."),this.timeout);
        worker.onmessage=({data})=>data.error ? fail(data.error) : finish(data.result);
        worker.onerror=event=>{event.preventDefault?.();fail(event.message || "Companion worker failed.");};
        worker.postMessage({document,ifc,idsBytes,modelId});
      } catch(error){fail(error.message);}
    });
  }
}
