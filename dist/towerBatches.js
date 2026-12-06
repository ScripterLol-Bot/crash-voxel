import { BoxGeometry, DynamicDrawUsage, InstancedBufferAttribute, InstancedMesh, Matrix4 } from 'three';
import { attribute, normalLocal, texture, uniform, uv, varying, vec2, vec3, vec4 } from 'three/tsl';
import { tabletFacade } from './tabletShaders.js';

const BIN_SIZE = 570;

export class TowerBatches {
  constructor(world) {
    this.world = world;
    this.scene = world.scene;
    this.floors = new Map();
    this.geometry = new BoxGeometry(1, 1, 1);
    this.geometry.clearGroups();
    this.matrix = new Matrix4();
  }

  addFloor(section) {
    const { x, z } = section.mesh.position;
    const key = Math.floor(x / BIN_SIZE) + ':' + Math.floor(z / BIN_SIZE);
    if (!this.floors.has(key)) this.floors.set(key, []);
    this.floors.get(key).push(section);
  }

  commit() {
    for (const floors of this.floors.values()) this.add(floors, floors[0].facadeMaterial);
    this.floors.clear();
  }

  add(sections, material) {
    const geometry = this.geometry.clone();
    const extents = new InstancedBufferAttribute(new Float32Array(sections.length * 3), 3).setUsage(DynamicDrawUsage);
    geometry.setAttribute('floorExtent', extents);
    if (!this.facade) {
      this.facade = this.world.standardMaterial({ map: material.map, roughness: material.roughness, metalness: material.metalness });
      if (this.world.directGL) tabletFacade(this.facade);
      else repeatInstancedFacade(this.facade, material);
    }
    const mesh = new InstancedMesh(geometry, this.facade, sections.length);
    mesh.name = 'Tower façades';
    mesh.instanceMatrix.setUsage(DynamicDrawUsage);
    mesh.castShadow = mesh.receiveShadow = true;
    const batch = { mesh, extents, sections: sections.slice() };
    for (let i = 0; i < sections.length; i++) {
      const section = sections[i];
      this.scene.remove(section.mesh);
      section.mesh.visible = false;
      section.instance = { batch, index: i };
      this.matrix.makeScale(...section.size).setPosition(section.mesh.position);
      mesh.setMatrixAt(i, this.matrix);
      extents.setXYZ(i, ...section.size);
      mesh.setColorAt(i, (section.facadeMaterial ?? section.section.facadeMaterial).color);
    }
    mesh.instanceColor.setUsage(DynamicDrawUsage);
    mesh.computeBoundingSphere();
    this.scene.add(mesh);
  }

  remove(section) {
    const instance = section.instance;
    if (!instance) return;
    const { batch: { mesh, extents, sections }, index } = instance;
    const last = sections.pop();
    if (last !== section) {
      mesh.getMatrixAt(sections.length, this.matrix);
      mesh.setMatrixAt(index, this.matrix);
      sections[index] = last;
      extents.setXYZ(index, ...last.size);
      extents.needsUpdate = true;
      mesh.setColorAt(index, (last.facadeMaterial ?? last.section.facadeMaterial).color);
      mesh.instanceColor.needsUpdate = true;
      last.instance.index = index;
      mesh.instanceMatrix.addUpdateRange(index * 16, 16);
      mesh.instanceMatrix.needsUpdate = true;
    }
    mesh.count = sections.length;
    mesh.visible = mesh.count > 0;
    section.instance = undefined;
  }
}

function repeatInstancedFacade(material, source) {
  const extent = varying(attribute('floorExtent', 'vec3'));
  const axis = varying(normalLocal.abs());
  const coordinates = uv();
  const span = vec2(axis.x.greaterThan(.5).select(extent.z, extent.x), extent.y);
  const tiled = coordinates.sub(.5).mul(span).div(vec2(12.7, 11.7)).add(.5);
  const cap = axis.y.greaterThan(.5);
  const ink = texture(source.map, tiled).rgb;
  material.colorNode = vec4(cap.select(vec3(.56, .57, .59), ink), 1);
  if (source.emissiveMap) {
    material.emissiveNode = cap.select(vec3(0), ink.mul(uniform(source.emissive), source.emissiveIntensity));
  }
}
