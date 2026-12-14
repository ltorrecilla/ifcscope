// Resolve local placement origins in model coordinates and metres. This does
// not infer geometry bounds or storey heights. Unsupported placement kinds and
// ambiguous units never silently become a zero elevation or a metre scale.
import { refId, refList } from "./qcp-ifctext.js";

const fail = (message,status="error") => ({status,message});
const numeric = value => /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?$/i.test(value || "") ? Number(value) : NaN;
// "(1., 2., 3.)": exporters may put spaces after commas (trimmed here)
const vector = value => value?.startsWith("(") ? value.slice(1,-1).split(",").map(s=>numeric(s.trim())) : [];
const dot = (a,b) => a.reduce((sum,n,i) => sum+n*b[i],0);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const unit = v => { const length=Math.hypot(...v); return length > 0 && Number.isFinite(length) ? v.map(n=>n/length) : null; };
const transform = (basis,v) => [0,1,2].map(i=>basis.reduce((sum,axis,j)=>sum+axis[i]*v[j],0));
const prefixes = {"$":1,".EXA.":1e18,".PETA.":1e15,".TERA.":1e12,".GIGA.":1e9,".MEGA.":1e6,".KILO.":1e3,".HECTO.":1e2,".DECA.":1e1,".DECI.":1e-1,".CENTI.":1e-2,".MILLI.":1e-3,".MICRO.":1e-6,".NANO.":1e-9,".PICO.":1e-12,".FEMTO.":1e-15,".ATTO.":1e-18};

export function placementIndex(entities,argsOf) {
  const unitScale = (id,seen=new Set()) => {
    if (seen.has(id) || seen.size > 32) return fail("Length unit reference is cyclic or too deep.");
    seen.add(id);
    const entity=entities.get(id), a=argsOf(id);
    if (a[1] !== ".LENGTHUNIT.") return fail("Expected a length unit.");
    if (entity?.type === "IFCSIUNIT" && a[3] === ".METRE." && Object.hasOwn(prefixes,a[2])) return {scale:prefixes[a[2]]};
    if (entity?.type === "IFCCONVERSIONBASEDUNIT") {
      const measureId=refId(a[3]), measure=argsOf(measureId);
      if (entities.get(measureId)?.type !== "IFCMEASUREWITHUNIT") return fail("Length conversion reference is unresolved.");
      const factor=numeric(measure[0]?.replace(/^[A-Z0-9_]+\((.*)\)$/,"$1"));
      const base=unitScale(refId(measure[1]),seen);
      if (base.status) return base;
      if (!(factor > 0) || !Number.isFinite(factor*base.scale)) return fail("Invalid length conversion factor.");
      return {scale:factor*base.scale};
    }
    return fail("Unsupported length unit.","unsupported");
  };
  const projects=[...entities].filter(([,e])=>e.type === "IFCPROJECT");
  let units=fail("Exactly one project with declared length units is required.","unsupported");
  if (projects.length === 1) {
    const assignment=refId(argsOf(projects[0][0])[8]);
    if (entities.get(assignment)?.type === "IFCUNITASSIGNMENT") {
      const lengths=refList(argsOf(assignment)[0]).filter(id=>argsOf(id)[1] === ".LENGTHUNIT.");
      if (lengths.length === 1) units=unitScale(lengths[0]);
    }
  }
  const cache=new Map();
  const resolve = (id,seen=new Set()) => {
    if (cache.has(id)) return cache.get(id);
    if (seen.has(id) || seen.size >= 256) return fail("Placement is cyclic or exceeds the traversal limit.");
    seen.add(id);
    const placement=entities.get(id), a=argsOf(id);
    if (!placement) return fail("Placement reference is unresolved.");
    if (placement.type !== "IFCLOCALPLACEMENT") return fail("Only local placements are supported.","unsupported");
    const axisId=refId(a[1]), axis=entities.get(axisId), b=argsOf(axisId);
    if (axis?.type !== "IFCAXIS2PLACEMENT3D") return fail("Only 3D axis placements are supported.","unsupported");
    const pointId=refId(b[0]), origin=vector(argsOf(pointId)[0]);
    if (entities.get(pointId)?.type !== "IFCCARTESIANPOINT" || origin.length !== 3 || !origin.every(Number.isFinite)) return fail("Invalid placement origin.");
    const direction = value => {
      const directionId=refId(value), v=vector(argsOf(directionId)[0]);
      return entities.get(directionId)?.type === "IFCDIRECTION" && v.length === 3 && v.every(Number.isFinite) ? unit(v) : null;
    };
    if ((b[1] === "$") !== (b[2] === "$")) return fail("Placement axes must be supplied together.");
    const z=b[1] === "$" ? [0,0,1] : direction(b[1]);
    const ref=b[2] === "$" ? [1,0,0] : direction(b[2]);
    if (!z || !ref) return fail("Invalid placement direction.");
    const x=unit(ref.map((n,i)=>n-dot(ref,z)*z[i]));
    if (!x) return fail("Placement axes are parallel.");
    let result={origin,basis:[x,cross(z,x),z]};
    if (a[0] !== "$") {
      const parent=resolve(refId(a[0]),seen);
      if (parent.status) return parent;
      result={origin:transform(parent.basis,origin).map((n,i)=>n+parent.origin[i]),basis:result.basis.map(v=>transform(parent.basis,v))};
    }
    if (!result.origin.every(Number.isFinite)) return fail("Placement coordinates exceed numeric limits.");
    cache.set(id,result);return result;
  };
  // origin in metres; xAxis = the placement's world X direction (unit
  // vector, no scale), used for plan rotation (coo-pyramid.js)
  const originOf = id => {
    if (units.status) return units;
    const placement=refId(argsOf(Number(id))[5]);
    if (placement == null) return {missing:true};
    const result=resolve(placement);
    return result.status ? result : {origin:result.origin.map(n=>n*units.scale),xAxis:result.basis[0]};
  };
  return {originOf,units};
}

// Version 1 origin-alignment core. Legacy height-envelope rules are never
// routed here implicitly; their migration still needs an explicit decision.
export function originAlignment(elementId,storeyId,index,below,above) {
  if (![below,above].every(n=>typeof n === "number" && Number.isFinite(n) && n >= 0)) return fail("Tolerances must be nonnegative metres.","invalid");
  const element=index.originOf(elementId), storey=index.originOf(storeyId);
  if (element.status || element.missing) return element;
  if (storey.status || storey.missing) return storey;
  const delta=element.origin[2]-storey.origin[2];
  const epsilon=1e-9*Math.max(1,Math.abs(delta),below,above);
  return {delta,failed:delta < -below-epsilon || delta > above+epsilon};
}
