import * as THREE from "three";
import { BVHShaderGLSL } from "three-mesh-bvh";

// The Daylight BVH on the viewer's own WebGL context, for shaders that trace
// rays inside live frames (S6 reflections). The real-time probe worker builds
// the BVH; this module only uploads copies of its four data textures, the same
// layout as three-mesh-bvh's MeshBVHUniformStruct. Positions are world space.
//
// Owner: daylight-preview.js, in real-time mode. setData(data) takes the
// worker's `bvh` message; clear() frees the textures; `uniforms.tree` is null
// while no BVH is loaded. The textures are uploaded at once so the first frame
// that uses them does not stall.

// GLSL for `uniform BVH tree` and bvhIntersectFirstHit().
export const VIEWER_BVH_GLSL = [BVHShaderGLSL.common_functions, BVHShaderGLSL.bvh_struct_definitions,
  BVHShaderGLSL.bvh_ray_functions].join("\n");
const FIELDS = ["index", "position", "bvhBounds", "bvhContents"];

function dataTexture({ data, width, height, format, type, internalFormat }) {
  const texture = new THREE.DataTexture(data, width, height, format, type);
  texture.internalFormat = internalFormat;
  texture.minFilter = texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** @param renderer  the viewer's THREE.WebGLRenderer */
export function createViewerBvh(renderer) {
  const uniforms = { tree: null, firstGlass: 0 };
  let info = null;

  function clear() {
    for (const field of FIELDS) uniforms.tree?.[field].dispose();
    uniforms.tree = null;
    info = null;
  }
  function setData(data) {
    clear();
    const start = performance.now();
    const tree = Object.fromEntries(FIELDS.map(field => [field, dataTexture(data.textures[field])]));
    for (const field of FIELDS) renderer.initTexture(tree[field]);
    uniforms.tree = tree;
    uniforms.firstGlass = data.firstGlass;
    info = { bytes: FIELDS.reduce((sum, field) => sum + data.textures[field].data.byteLength, 0),
      uploadMs: performance.now() - start, triangles: data.triangles, bounds: data.bounds };
  }
  return { uniforms, glsl: VIEWER_BVH_GLSL, setData, clear, dispose: clear, get info() { return info; } };
}
