import { BoxGeometry, Color, DynamicDrawUsage, InstancedMesh, Matrix4 } from 'three';

const CELL = 820;

// All identical opaque box surfaces in a cell can be drawn together, while
// each retains its own collision, material, and destruction state.
export class SectionBatches {
  constructor(scene, colorMaterial) {
    this.scene = scene;
    this.colorMaterial = colorMaterial;
    this.geometry = new BoxGeometry(1, 1, 1);
    this.geometry.clearGroups();
    this.matrix = new Matrix4();
    this.color = new Color();
  }

  build(sections) {
    const bins = new Map();
    for (const section of sections) {
      const { mesh } = section;
      if (section.breachable || section.instance || section.propInstances || mesh.geometry?.type !== 'BoxGeometry'
          || mesh.children.length || Array.isArray(mesh.material)) continue;
      const tinted = section.kind === 'concrete';
      const material = tinted ? this.colorMaterial : mesh.material;
      const key = [Math.floor(mesh.position.x / CELL), Math.floor(mesh.position.z / CELL), material.id].join(':');
      if (!bins.has(key)) bins.set(key, { material, tinted, sections: [] });
      bins.get(key).sections.push(section);
    }
    for (const { material, tinted, sections } of bins.values()) {
      if (sections.length < 2) continue;
      const mesh = new InstancedMesh(this.geometry, material, sections.length);
      mesh.name = 'Breakable scenery cell';
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      const batch = { mesh, sections, tinted };
      for (let index = 0; index < sections.length; index++) {
        const section = sections[index];
        mesh.setMatrixAt(index, this.matrix.makeScale(...section.size).setPosition(section.mesh.position));
        if (tinted) mesh.setColorAt(index, this.color.set(section.color));
        this.scene.remove(section.mesh);
        section.mesh.visible = false;
        section.boxInstance = { batch, index };
      }
      mesh.computeBoundingSphere();
      this.scene.add(mesh);
    }
  }

  remove(section) {
    if (!section.boxInstance) return;
    const { batch: { mesh, sections, tinted }, index } = section.boxInstance;
    const last = sections.pop();
    if (last !== section) {
      mesh.getMatrixAt(sections.length, this.matrix);
      mesh.setMatrixAt(index, this.matrix);
      mesh.instanceMatrix.addUpdateRange(index * 16, 16);
      mesh.instanceMatrix.needsUpdate = true;
      if (tinted) {
        mesh.setColorAt(index, this.color.set(last.color));
        mesh.instanceColor.addUpdateRange(index * 3, 3);
        mesh.instanceColor.needsUpdate = true;
      }
      sections[index] = last;
      last.boxInstance.index = index;
    }
    mesh.count = sections.length;
    mesh.visible = mesh.count > 0;
    section.boxInstance = undefined;
  }
}
