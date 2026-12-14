// Untrusted XSD patterns and IFC traversal execute off the UI thread. The owner
// terminates this worker on timeout, replacement or disposal.
import {checkStandardIds} from "./qcp-ids-engine.js";
self.onmessage = ({data}) => {
  try { self.postMessage({result: checkStandardIds(data.xml, data.ifc, data.identities)}); }
  catch (error) { self.postMessage({error: error.message}); }
};
