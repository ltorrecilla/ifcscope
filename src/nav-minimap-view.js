// Minimap view (P16 N3, 2026-12-14): the corner overlay on the 3D view.
//
// Draws the grey top picture (D107) and the camera marker from
// src/nav-minimap.js on a canvas, and turns pointer input into two
// callbacks: a click moves the camera there, a drag from the dot or cone
// turns the view (D103). No engine import: main.js owns the picture, the
// camera and the corner (cube or map, D99/D105).

/**
 * @param {{ parent: HTMLElement, size?: number,
 *           labels: () => { title: string, refresh: string },
 *           onMove: (px: number, py: number) => void,
 *           onTurn: (px: number, py: number) => void,
 *           onRefresh: () => void }} opts
 */
export function createMinimapView({ parent, size = 160, labels, onMove, onTurn, onRefresh }) {
  const root = document.createElement("div");
  root.className = "viewer-minimap hidden";
  root.style.width = root.style.height = size + "px";
  const canvas = document.createElement("canvas");
  canvas.className = "viewer-minimap-canvas";
  const refresh = document.createElement("button");
  refresh.type = "button";
  refresh.className = "viewer-minimap-refresh";
  refresh.innerHTML = '<i data-lucide="refresh-cw"></i>';
  const note = document.createElement("div");
  note.className = "viewer-minimap-note hidden";
  root.append(canvas, refresh, note);
  parent.appendChild(root);
  window.lucide?.createIcons?.({ root });

  let picture = null; // grey canvas from main.js, or null
  let marker = null; // cameraMarker() result, or null
  let visible = false;

  const isDark = () => document.documentElement.classList.contains("dark");

  function applyLabels() {
    const l = labels();
    canvas.title = l.title;
    refresh.title = l.refresh;
    refresh.setAttribute("aria-label", l.refresh);
  }
  applyLabels();

  function draw() {
    if (!visible) return;
    const dpr = window.devicePixelRatio || 1;
    const px = Math.round(size * dpr);
    if (canvas.width !== px) canvas.width = canvas.height = px;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);
    if (picture) {
      // grey on light, inverted grey on dark: never the model colours
      ctx.filter = isDark() ? "invert(0.9)" : "none";
      ctx.drawImage(picture, 0, 0, size, size);
      ctx.filter = "none";
    }
    if (!marker) return;
    const blue = isDark() ? "#60a5fa" : "#2563eb";
    if (marker.cone) {
      ctx.beginPath();
      marker.cone.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fillStyle = isDark() ? "rgba(96,165,250,0.3)" : "rgba(37,99,235,0.25)";
      ctx.fill();
      ctx.strokeStyle = blue;
      ctx.lineWidth = 1;
      ctx.stroke();
    }
    if (marker.arrow !== null) {
      // camera outside the map: arrow on the edge pointing to it (D104)
      const a = marker.arrow;
      ctx.beginPath();
      ctx.moveTo(marker.x + Math.cos(a) * 6, marker.y + Math.sin(a) * 6);
      ctx.lineTo(marker.x + Math.cos(a + 2.4) * 6, marker.y + Math.sin(a + 2.4) * 6);
      ctx.lineTo(marker.x + Math.cos(a - 2.4) * 6, marker.y + Math.sin(a - 2.4) * 6);
      ctx.closePath();
      ctx.fillStyle = blue;
      ctx.fill();
      return;
    }
    ctx.beginPath();
    ctx.arc(marker.x, marker.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = blue;
    ctx.fill();
    ctx.strokeStyle = isDark() ? "#171717" : "#ffffff";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }

  // pointer: press on the dot or inside the cone = turn; else a click moves
  const local = (e) => {
    const r = canvas.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * size, y: ((e.clientY - r.top) / r.height) * size };
  };
  const onMarker = (p) => {
    if (!marker || marker.arrow !== null) return false;
    if (Math.hypot(p.x - marker.x, p.y - marker.y) <= 10) return true;
    return !!marker.cone && insidePolygon(p, marker.cone);
  };
  let press = null; // { turn, start, moved }
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const p = local(e);
    press = { turn: onMarker(p), start: p, moved: false };
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone: drag ends on its own */ }
    e.preventDefault();
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!press) return;
    const p = local(e);
    if (Math.hypot(p.x - press.start.x, p.y - press.start.y) > 3) press.moved = true;
    if (press.turn && press.moved) onTurn(p.x, p.y);
  });
  const end = (e) => {
    if (!press) return;
    const p = local(e);
    if (!press.turn && !press.moved && e.type === "pointerup") onMove(p.x, p.y);
    press = null;
  };
  canvas.addEventListener("pointerup", end);
  canvas.addEventListener("pointercancel", end);
  refresh.addEventListener("click", () => onRefresh());

  return {
    element: root,
    size,
    setPicture(img) { picture = img; draw(); },
    setMarker(m) { marker = m; draw(); },
    setNote(text) {
      note.textContent = text || "";
      note.classList.toggle("hidden", !text);
    },
    setVisible(on) {
      if (visible === !!on) return;
      visible = !!on;
      root.classList.toggle("hidden", !visible);
      if (visible) draw();
    },
    isVisible: () => visible,
    redraw: draw,
    applyLabels,
  };
}

// even-odd point in polygon (map pixels)
function insidePolygon(p, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    if ((yi > p.y) !== (yj > p.y) && p.x < ((xj - xi) * (p.y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
