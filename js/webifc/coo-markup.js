// ============================================================
// coo-markup.js - issue screenshot markup, pure core (P13, B3)
// ------------------------------------------------------------
// The shapes a user draws on an issue screenshot, and how they are drawn.
// No DOM: the editor (coo-markup-panel.js, B4) handles input and canvases;
// this file only turns shapes into 2D-context calls.
//
// Shapes are plain JSON in IMAGE pixels (the screenshot's natural size), so
// the same list draws on the editor's display canvas and on the saved PNG
// at any scale, and can be stored for re-editing (D17):
//   cloud  { x, y, w, h, size }        revision cloud around a box (drag)
//   arrow  { x1, y1, x2, y2, size }    arrow pointing at (x2, y2) (drag)
//   check  { x, y, r, size }           green tick (click)
//   cross  { x, y, r, size }           red X (click)
//   text   { x, y, text, size }        short note, top-left at (x, y) (click)
// size: stroke width in image pixels (strokeWidthFor()).
// Colours (D18, one per tool): green check, red everything else.
// ============================================================

export const MARKUP_BUILD = 2; // 2: white edge under the check and the cross (B9); 1: core
export const MARKUP_TOOLS = ["cloud", "arrow", "check", "cross", "text"];
export const MARKUP_COLORS = { cloud: "#dc2626", arrow: "#dc2626", check: "#16a34a", cross: "#dc2626", text: "#dc2626" };
const TEXT_HALO = "#ffffff";
const TEXT_MAX = 80;
const MIN_BOX = 8;      // px: a smaller cloud drag is a mis-click
const MIN_ARROW = 10;   // px

const num = (v) => typeof v === "number" && Number.isFinite(v);

// stroke width for a screenshot: readable at 800 px, at 4K and in the dock
// thumbnail (2 px looked faint on a real 952 px model screenshot, B5)
export function strokeWidthFor(width, height) {
  return Math.max(3, Math.round(Math.max(width, height) / 320));
}

// a shape from the editor's input: a = pointer down, b = pointer up (drag
// tools) or null (click tools); opts: { size, text }. null = nothing to add
export function makeShape(tool, a, b, opts = {}) {
  const size = num(opts.size) && opts.size > 0 ? opts.size : 2;
  if (!a || !num(a.x) || !num(a.y)) return null;
  switch (tool) {
    case "cloud": {
      if (!b || !num(b.x) || !num(b.y)) return null;
      const w = Math.abs(b.x - a.x), h = Math.abs(b.y - a.y);
      if (w < MIN_BOX || h < MIN_BOX) return null;
      return { type: "cloud", x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w, h, size };
    }
    case "arrow": {
      if (!b || !num(b.x) || !num(b.y)) return null;
      if (Math.hypot(b.x - a.x, b.y - a.y) < MIN_ARROW) return null;
      return { type: "arrow", x1: a.x, y1: a.y, x2: b.x, y2: b.y, size };
    }
    case "check":
    case "cross":
      return { type: tool, x: a.x, y: a.y, r: size * 10, size };   // 20 px at 800 px wide
    case "text": {
      const text = String(opts.text ?? "").replace(/\s+/g, " ").trim().slice(0, TEXT_MAX);
      return text ? { type: "text", x: a.x, y: a.y, text, size } : null;
    }
    default:
      return null;
  }
}

// a stored or received shape, checked field by field; null when unusable.
// Returns a copy with the known fields only.
function cleanShape(s) {
  if (!s || typeof s !== "object" || !num(s.size) || s.size <= 0) return null;
  const all = (...keys) => keys.every((k) => num(s[k]));
  switch (s.type) {
    case "cloud": return all("x", "y", "w", "h") && s.w > 0 && s.h > 0 ? { type: "cloud", x: s.x, y: s.y, w: s.w, h: s.h, size: s.size } : null;
    case "arrow": return all("x1", "y1", "x2", "y2") ? { type: "arrow", x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, size: s.size } : null;
    case "check":
    case "cross": return all("x", "y", "r") && s.r > 0 ? { type: s.type, x: s.x, y: s.y, r: s.r, size: s.size } : null;
    case "text": return all("x", "y") && typeof s.text === "string" && s.text.trim() ? { type: "text", x: s.x, y: s.y, text: s.text.slice(0, TEXT_MAX), size: s.size } : null;
    default: return null;
  }
}
export function validShapes(list) {
  return Array.isArray(list) ? list.map(cleanShape).filter(Boolean) : [];
}

// Revision cloud: half-circle bumps along the box, clockwise on screen
// (y down), each bulging outward. arcLen: bump width; every side gets a
// whole number of equal bumps (at least one). Canvas arc() from start to
// end, clockwise: the arc passes through the outward side.
export function cloudArcs(box, arcLen) {
  const { x, y, w, h } = box;
  const corners = [[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]];
  const out = [];
  for (let i = 0; i < 4; i++) {
    const [px, py] = corners[i], [qx, qy] = corners[i + 1];
    const len = Math.hypot(qx - px, qy - py);
    const dx = (qx - px) / len, dy = (qy - py) / len;
    const n = Math.max(1, Math.round(len / arcLen));
    const step = len / n;
    const start = Math.atan2(-dy, -dx);
    for (let k = 0; k < n; k++) {
      const t = step * (k + 0.5);
      out.push({ cx: px + dx * t, cy: py + dy * t, r: step / 2, start, end: start + Math.PI });
    }
  }
  return out;
}

// filled head of an arrow ending at (x2, y2): [tip, left barb, right barb]
export function arrowHead(x1, y1, x2, y2, size) {
  const len = Math.max(10, size * 5);
  const ang = (28 * Math.PI) / 180;
  const d = Math.hypot(x1 - x2, y1 - y2) || 1;
  const bx = (x1 - x2) / d, by = (y1 - y2) / d;   // tip -> tail
  const turn = (a) => ({ x: x2 + (bx * Math.cos(a) - by * Math.sin(a)) * len, y: y2 + (bx * Math.sin(a) + by * Math.cos(a)) * len });
  return [{ x: x2, y: y2 }, turn(ang), turn(-ang)];
}

function strokeLine(ctx, pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.stroke();
}

// lines drawn twice: a white edge twice as wide first, then the colour on
// top, so a green check or red X stays readable on any model colour (the
// same light halo as the text)
function strokeWithEdge(ctx, lines, color, width) {
  ctx.strokeStyle = TEXT_HALO;
  ctx.lineWidth = width * 2;
  for (const pts of lines) strokeLine(ctx, pts);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  for (const pts of lines) strokeLine(ctx, pts);
}

// draws one checked shape; s: scale from image pixels to canvas pixels
function drawShape(ctx, sh, s) {
  const color = MARKUP_COLORS[sh.type];
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = sh.size * s;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  switch (sh.type) {
    case "cloud": {
      ctx.beginPath();
      for (const a of cloudArcs(sh, Math.max(12, sh.size * 10)))
        ctx.arc(a.cx * s, a.cy * s, a.r * s, a.start, a.end, false);
      ctx.stroke();
      break;
    }
    case "arrow": {
      const [tip, l, r] = arrowHead(sh.x1, sh.y1, sh.x2, sh.y2, sh.size);
      // the shaft stops inside the head, so the round cap does not show past the tip
      const back = { x: (l.x + r.x) / 2, y: (l.y + r.y) / 2 };
      strokeLine(ctx, [[sh.x1 * s, sh.y1 * s], [back.x * s, back.y * s]]);
      ctx.beginPath();
      ctx.moveTo(tip.x * s, tip.y * s);
      ctx.lineTo(l.x * s, l.y * s);
      ctx.lineTo(r.x * s, r.y * s);
      ctx.closePath();
      ctx.fill();
      break;
    }
    case "check": {
      const { x, y, r } = sh;
      strokeWithEdge(ctx, [[[(x - r) * s, y * s], [(x - r * 0.3) * s, (y + r * 0.7) * s], [(x + r) * s, (y - r * 0.8) * s]]], color, sh.size * s);
      break;
    }
    case "cross": {
      const { x, y } = sh, r = sh.r * 0.8;
      strokeWithEdge(ctx, [
        [[(x - r) * s, (y - r) * s], [(x + r) * s, (y + r) * s]],
        [[(x + r) * s, (y - r) * s], [(x - r) * s, (y + r) * s]],
      ], color, sh.size * s);
      break;
    }
    case "text": {
      ctx.font = `bold ${Math.max(10, Math.round(sh.size * 7 * s))}px sans-serif`;
      ctx.textBaseline = "top";
      // light halo first: the note stays readable on any model colour
      ctx.lineWidth = sh.size * 2 * s;
      ctx.strokeStyle = TEXT_HALO;
      ctx.strokeText(sh.text, sh.x * s, sh.y * s);
      ctx.fillText(sh.text, sh.x * s, sh.y * s);
      break;
    }
  }
}

// draws every usable shape; broken ones are skipped. The context's state
// (colours, widths, font) is restored after each shape.
export function draw(ctx, shapes, scale = 1) {
  for (const raw of shapes || []) {
    const sh = cleanShape(raw);
    if (!sh) continue;
    ctx.save();
    try { drawShape(ctx, sh, scale); }
    finally { ctx.restore(); }
  }
}

// size of the saved PNG (D20): at most maxWidth wide, same ratio
export function outputSize(width, height, maxWidth = 1600) {
  const scale = Math.min(1, maxWidth / width);
  return { width: Math.round(width * scale), height: Math.round(height * scale), scale };
}

// screenshot + shapes onto one canvas context of size out (outputSize())
export function flatten(ctx, image, shapes, out) {
  ctx.drawImage(image, 0, 0, out.width, out.height);
  draw(ctx, shapes, out.scale);
}

// ---------------- re-editing (D17) ----------------
// The viewer keeps, in this browser only, the original screenshot and the
// shapes of a marked-up issue, so "Edit markup" starts again from the clean
// image. imageStamp() identifies the PNG that markup produced: when the issue
// later shows another image (Update screenshot, a newer save from another
// browser), the kept markup no longer belongs to it.
// Stamp: length + FNV-1a 32 of the bytes (identity, not security).
export function imageStamp(bytes) {
  if (!bytes || typeof bytes.length !== "number") return null;
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return bytes.length + ":" + h.toString(16);
}
// record: { original, shapes, stamp }; current: the issue's image bytes now
export function markupApplies(record, current) {
  return !!record && typeof record.original === "string" && !!record.original &&
    !!current && record.stamp === imageStamp(current);
}

// Undo history of the shape list. Every change pushes a new list; clear is
// a change too, so undo brings cleared shapes back. Lists handed out are
// copies: the history is the only owner.
export function createHistory(initial = []) {
  const stack = [validShapes(initial)];
  const top = () => stack[stack.length - 1];
  return {
    shapes: () => top().map((sh) => ({ ...sh })),
    add(shape) {
      const sh = cleanShape(shape);
      if (!sh) return false;
      stack.push([...top(), sh]);
      return true;
    },
    undo() {
      if (stack.length > 1) stack.pop();
    },
    clear() {
      if (top().length) stack.push([]);
    },
    canUndo: () => stack.length > 1,
  };
}
