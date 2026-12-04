import { BoxGeometry, DynamicDrawUsage, InstancedMesh, Matrix4 } from 'three';

const BIN_SIZE = 570;

export class TowerBatches {
  constructor(scene) {
    this.scene = scene;
    this.floors = new Map();
    this.geometry = new BoxGeometry(1, 1, 1);
    this.geometry.clearGroups();
    this.matrix = new Matrix4();
  }

  addFloor(section) {
    const { x, z } = section.mesh.position;
    const key = Math.floor(x / BIN_SIZE) + ':' + Math.floor(z / BIN_SIZE) + ':' + section.facadeMaterial.id;
    if (!this.floors.has(key)) this.floors.set(key, []);
    this.floors.get(key).push(section);
  }

  commit() {
    for (const floors of this.floors.values()) this.add(floors, floors[0].facadeMaterial);
    this.floors.clear();
  }

  add(sections, material) {
    const mesh = new InstancedMesh(this.geometry, material, sections.length);
    mesh.name = 'Tower façades';
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = mesh.receiveShadow = true;
    const batch = { mesh, sections: sections.slice() };
    for (let i = 0; i < sections.length; i++) {
      const section = sections[i];
      this.scene.remove(section.mesh);
      section.mesh.visible = false;
      section.instance = { batch, index: i };
      this.matrix.makeScale(...section.size).setPosition(section.mesh.position);
      mesh.setMatrixAt(i, this.matrix);
    }
    mesh.computeBoundingSphere();
    this.scene.add(mesh);
  }

  remove(section) {
    const instance = section.instance;
    if (!instance) return;
    const { batch: { mesh, sections }, index } = instance;
    const last = sections.pop();
    if (last !== section) {
      mesh.getMatrixAt(sections.length, this.matrix);
      mesh.setMatrixAt(index, this.matrix);
      sections[index] = last;
      last.instance.index = index;
      mesh.instanceMatrix.addUpdateRange(index * 16, 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
    mesh.count = sections.length;
    mesh.visible = mesh.count > 0;
    section.instance = undefined;
  }
}

export function repeatInstancedFacade(material) {
  const compile = material.onBeforeCompile;
  material.onBeforeCompile = function (shader, renderer) {
    compile.call(this, shader, renderer);
    shader.vertexShader = 'varying float vTowerCap;\n' + shader.vertexShader.replace('#include <uv_vertex>', `
      #include <uv_vertex>
      vTowerCap = 0.;
      #if defined(USE_INSTANCING) && defined(USE_MAP)
        vTowerCap = step(.5, abs(normal.y));
        vec3 extent = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
        vec2 tileSize = vec2(abs(normal.x) > .5 ? extent.z : extent.x, abs(normal.y) > .5 ? extent.z : extent.y);
        vec2 tiles = (uv - .5) * tileSize / vec2(12.7, 11.7) + .5;
        vMapUv = (mapTransform * vec3(tiles, 1.)).xy;
        #ifdef USE_EMISSIVEMAP
          vEmissiveMapUv = (emissiveMapTransform * vec3(tiles, 1.)).xy;
        #endif
      #endif
    `);
    shader.fragmentShader = 'varying float vTowerCap;\n' + shader.fragmentShader
      .replace('#include <map_fragment>', `
        if (vTowerCap < .5) {
          #include <map_fragment>
        } else {
          diffuseColor.rgb *= vec3(.56, .57, .59);
        }
      `)
      .replace('#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        totalEmissiveRadiance *= 1. - vTowerCap;
      `);
  };
}
