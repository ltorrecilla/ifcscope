// Worker boundary: all versioned regex/model evaluation stays off the UI thread.
import {evaluateCompanion} from "./qcp-companion.js";
self.onmessage=async ({data})=>{
  try { self.postMessage({result:await evaluateCompanion(data.document,data.ifc,data.idsBytes,data.modelId)}); }
  catch(error) { self.postMessage({error:error.message}); }
};
