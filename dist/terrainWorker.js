import { buildTerrainData } from './terrainData.js';

self.onmessage = ({ data: { map, detail } }) => {
  const terrain = buildTerrainData(map, detail);
  const arrays = [terrain.vertices, terrain.triangles, terrain.renderVertices, terrain.renderTriangles,
    terrain.colors, terrain.uv, terrain.normals];
  self.postMessage(terrain, [...new Set(arrays.map((array) => array.buffer))]);
};
