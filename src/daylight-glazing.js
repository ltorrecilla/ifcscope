import { Box3, Matrix4, Ray, Vector3 } from "three";

const SCAN_BATCH = 128;

// Only architectural glazing is eligible. Names in the app languages (S8b):
// English and German "glas" anywhere (Glass, Isolierglas, Verglasung), Spanish
// vidrio/cristal, Portuguese vidro/vidraça, Italian vetro/vetrata, French verre/vitrage,
// Korean 유리, Japanese ガラス/硝子, Chinese 玻璃. Accents are ignored.
const GLASS_NAME = /glas|glazed|glazing|vidrio|vidro|vidrac|cristal|vetro|vetrat|verre|verriere|vitre|vitrage|유리|글라스|ガラス|硝子|玻璃/i;
// Opaque products and frame parts in the same languages: glass fibre (and
// GRP), foam and cellular glass, glass wool and fleece, glazed or enamelled
// tiles and panels. Tempered glass (钢化玻璃) is glass; 玻璃钢 is GRP.
const NOT_GLASS = new RegExp([
  "\\b(?:spandrel|frame|framing|mullion|reinforced|unglazed|gasket|bead|sealant)\\b", "opac",
  "fib(?:er|re|ra)", "faser", "vlies", "foam", "schaum", "espuma", "schiuma", "cellula", "celular",
  "wool", "wolle", "lana", "laine", "la de vidro", "glasiert", "glasur", "emaille", "vetroresina",
  "fliese", "tile", "azulejo", "piastrell", "carrelage",
  "섬유", "글라스울", "유리솜", "발포", "불투명", "타일",
  "繊維", "発泡", "不透明", "タイル",
  "纤维", "纖維", "玻璃棉", "泡沫", "玻璃钢", "玻璃鋼", "瓷砖", "瓷磚", "釉",
].join("|"), "i");
function namesGlazing(name = "") {
  // NFD then NFC: Latin accents drop, Hangul and kana recompose.
  const label = name.replaceAll("_", " ").normalize("NFD").replace(/[̀-ͯ]/g, "").normalize("NFC");
  return GLASS_NAME.test(label) && !NOT_GLASS.test(label);
}

// Compare all parts in the candidate's coordinates. Fragment samples may share
// a representation while having different placements in the same assembly.
function localGeometry(part, inverse) {
  const transform = new Matrix4().multiplyMatrices(inverse, part.transform);
  const vertices = [];
  const box = new Box3();
  for (let i = 0; i < part.positions.length; i += 3) {
    const vertex = new Vector3().fromArray(part.positions, i).applyMatrix4(transform);
    vertices.push(vertex);
    box.expandByPoint(vertex);
  }
  return { vertices, box, indices: part.indices };
}

// A ray through actual triangles distinguishes a solid infill from a hollow
// frame with nearly identical outer dimensions.
function covers(mesh, axes, u, v) {
  const [width, height, depth] = axes;
  const origin = new Vector3();
  origin[width] = u;
  origin[height] = v;
  origin[depth] = mesh.box.min[depth] - 1;
  const direction = new Vector3();
  direction[depth] = 1;
  const ray = new Ray(origin, direction);
  const hit = new Vector3();
  const { vertices, indices } = mesh;
  const count = indices?.length ?? vertices.length;
  for (let i = 0; i + 2 < count; i += 3) {
    const a = vertices[indices?.[i] ?? i];
    const b = vertices[indices?.[i + 1] ?? i + 1];
    const c = vertices[indices?.[i + 2] ?? i + 2];
    if (ray.intersectTriangle(a, b, c, false, hit)) return true;
  }
  return false;
}

// The frame may be one ring or several bars (sill, jambs, head): together the
// peers level with the pane must cover each edge but not the pane's centre.
function surroundsPane(frames, pane, axes) {
  const [u, v, d] = axes;
  const { min, max } = pane.box;
  // A peer with the pane's own outline is a stacked pane (double glazing), not a frame.
  const sameOutline = box => [u, v].every(k => Math.abs(box.min[k] - min[k]) < 0.005 && Math.abs(box.max[k] - max[k]) < 0.005);
  const near = frames.filter(frame => frame.box.max[d] >= min[d] - 0.005 && frame.box.min[d] <= max[d] + 0.005 &&
    !sameOutline(frame.box));
  if (!near.length) return false;
  const outer = new Box3();
  for (const frame of near) outer.union(frame.box);
  if (outer.min[u] >= min[u] || outer.max[u] <= max[u] ||
      outer.min[v] >= min[v] || outer.max[v] <= max[v]) return false;
  const hit = (x, y) => near.some(frame => covers(frame, axes, x, y));
  const x = (min[u] + max[u]) / 2;
  const y = (min[v] + max[v]) / 2;
  if (hit(x, y)) return false;
  // Test the frame just outside each pane edge: at most 25 mm, so a mullion
  // between two bays counts and the neighbouring opening is never sampled.
  const step = (edge, bound) => edge + Math.sign(bound - edge) * Math.min(0.025, Math.abs(bound - edge) / 2);
  return hit(step(min[u], outer.min[u]), y) && hit(step(max[u], outer.max[u]), y) &&
    hit(x, step(min[v], outer.min[v])) && hit(x, step(max[v], outer.max[v]));
}

// Width, height and depth axes of a part, largest extent first.
function paneAxes(pane) {
  const size = pane.box.getSize(new Vector3());
  return ["x", "y", "z"].sort((a, b) => size[b] - size[a]);
}

function isFramedInfill(part, parts) {
  const inverse = new Matrix4().copy(part.transform).invert();
  const pane = localGeometry(part, inverse);
  const size = pane.box.getSize(new Vector3());
  const axes = paneAxes(pane);
  const [u, v, d] = axes;
  // Fragment geometry is in metres. Reject long narrow trim and deep solid panels.
  // Strip windows reach 220 × 3,470 mm (6 %); beads stay under 1 % or 100 mm.
  // Insulating glass is up to 60 mm deep whatever the pane size.
  if (size[v] < 0.1 || size[v] < size[u] * 0.04 || size[d] > Math.max(size[v] * 0.08, 0.06)) return false;
  for (const [x, y] of [[0.5, 0.5], [0.2, 0.2], [0.8, 0.2], [0.2, 0.8], [0.8, 0.8]]) {
    if (!covers(pane, axes, pane.box.min[u] + size[u] * x, pane.box.min[v] + size[v] * y)) return false;
  }
  return surroundsPane(parts.filter(peer => peer !== part).map(peer => localGeometry(peer, inverse)), pane, axes);
}

// Read only the forward material links. Following inverse links also brings in
// unrelated windows that share this material set.
async function constituentNames(model, rows) {
  const setIds = new Set();
  for (const row of rows) {
    for (const link of row.HasAssociations ?? []) {
      if (link._category.value === "IFCMATERIALCONSTITUENTSET") setIds.add(link._localId.value);
    }
  }
  const names = new Map();
  if (!setIds.size) return names;
  const sets = await model.getRelations([...setIds]);
  const children = new Set();
  for (const set of sets.values()) {
    for (const id of set.data.MaterialConstituents ?? []) children.add(id);
  }
  if (!children.size) return names;
  const constituents = await model.getItemsData([...children], {
    attributesDefault: true, relations: { Material: { attributes: true, relations: false } },
  });
  const byId = new Map(constituents.map(row => [row._localId.value, row]));
  for (const [id, set] of sets) {
    const labels = [];
    for (const child of set.data.MaterialConstituents ?? []) {
      const constituent = byId.get(child);
      if (constituent?.Name?.value) labels.push(constituent.Name.value);
      for (const material of constituent?.Material ?? []) {
        if (material.Name?.value) labels.push(material.Name.value);
      }
    }
    names.set(id, labels);
  }
  return names;
}

function materialLabels(link, sets) {
  if (link._category.value === "IFCMATERIAL") return [link.Name?.value ?? ""];
  return sets.get(link._localId.value) ?? [];
}

function glassSamples(row, parts, sets, alpha) {
  const result = new Map();
  if (!parts.length || parts.some(part => !Number.isInteger(part.sampleId))) return result;
  const associations = row.HasAssociations ?? [];
  const materials = associations.map(link => materialLabels(link, sets));
  const hasGlass = materials.some(labels => labels.some(namesGlazing));
  const category = row._category.value;
  if (category.startsWith("IFCPLATE") || category === "IFCBUILDINGELEMENTPART") {
    const glassOnly = hasGlass && materials.every(labels => labels.length && labels.every(namesGlazing));
    const namedPane = !associations.length && parts.length === 1 &&
      namesGlazing(row.ObjectType?.value ?? row.Name?.value);
    if (glassOnly || namedPane) {
      for (const part of parts) result.set(part.sampleId, glassOnly ? "glass-material" : "named-pane");
    }
    return result;
  }
  // A split sample must be judged as a whole. Every framed pane counts
  // (multi-pane windows). A candidate that frames another candidate is a
  // leaf or sash around a vision panel and stays opaque.
  if (parts.length < 2 || parts.some(part => !part.positions?.length || !part.transform?.elements)) return result;
  if (new Set(parts.map(part => part.sampleId)).size !== parts.length) return result;
  const hasOpaquePeer = parts.some(part => alpha.get(part.sampleId) === 255);
  const distinctTransparency = hasOpaquePeer && parts.some(part => alpha.get(part.sampleId) < 255);
  const candidates = parts.filter(part => {
    if (distinctTransparency && !(alpha.get(part.sampleId) < 255)) return false;
    return (hasGlass || (!associations.length && distinctTransparency)) && isFramedInfill(part, parts);
  });
  const panes = candidates.length < 2 ? candidates : candidates.filter(outer => {
    const inverse = new Matrix4().copy(outer.transform).invert();
    const frame = localGeometry(outer, inverse);
    return !candidates.some(inner => {
      if (inner === outer) return false;
      const pane = localGeometry(inner, inverse);
      return surroundsPane([frame], pane, paneAxes(pane));
    });
  });
  for (const pane of panes) result.set(pane.sampleId, hasGlass ? "framed-glass-infill" : "framed-transparent-infill");
  return result;
}

/** Read one model's original fragment data. Return element → sample → reason.
 * Missing entries use matte white. The scan owns no materials or viewer state. */
export async function classifyDaylightGlazing(model) {
  const groups = await model.getItemsOfCategories([/^IFC(?:(?:PLATE|WINDOW|DOOR)(?:STANDARDCASE)?|BUILDINGELEMENTPART)$/]);
  const ids = Object.values(groups).flat();
  const panes = new Map();
  // Bound worker transfers on large federations. Query each model independently.
  // 128 per batch: fewer worker round trips (Labor: 2,700 candidates).
  for (let start = 0; start < ids.length; start += SCAN_BATCH) {
    const batch = ids.slice(start, start + SCAN_BATCH);
    const [rows, geometry] = await Promise.all([
      model.getItemsData(batch, { attributesDefault: true, relations: {
        HasAssociations: { attributes: true, relations: false },
      } }),
      model.getItemsGeometry(batch),
    ]);
    const partsByItem = new Map();
    for (const parts of geometry) {
      if (parts.length) partsByItem.set(parts[0].localId, parts);
    }
    const sets = await constituentNames(model, rows);
    const sampleIds = geometry.flat().map(part => part.sampleId).filter(Number.isInteger);
    if (!sampleIds.length) continue;
    const samples = await model.getSamples(sampleIds);
    const materials = await model.getMaterials([...new Set([...samples.values()].map(sample => sample.material))]);
    const alpha = new Map();
    for (const [id, sample] of samples) alpha.set(id, materials.get(sample.material)?.a);
    for (const row of rows) {
      const id = row._localId.value;
      const matches = glassSamples(row, partsByItem.get(id) ?? [], sets, alpha);
      if (matches.size) panes.set(id, matches);
    }
  }
  return panes;
}
