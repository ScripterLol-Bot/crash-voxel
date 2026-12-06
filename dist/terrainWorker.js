import { buildTerrainData } from './terrainData.js';

self.onmessage = ({ data: { map, detail } }) => {
  const terrain = buildTerrainData(map, detail);
  const transfer = [terrain.vertices, terrain.colors, terrain.uv, terrain.triangles, terrain.renderTriangles, terrain.normals]
    .filter(Boolean).map((array) => array.buffer);
  self.postMessage(terrain, transfer);
};
