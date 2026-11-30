import * as THREE from 'three';
import { VehicleId, VehicleSpec } from './types';

export interface DriverRigHandle {
  root: THREE.Group;
  torsoPivot: THREE.Group;
  headPivot: THREE.Group;
  leftArmPivot: THREE.Group;
  rightArmPivot: THREE.Group;
  updateGForce: (
    ax: number,
    ay: number,
    throttle: number,
    brake: number,
    dt: number
  ) => void;
}

export interface MudflapHandle {
  pivots: THREE.Group[];
  updateFlutter: (speedMs: number, groundedCount: number, timeSec: number) => void;
}

export interface MechanicalExtrasResult {
  driver: DriverRigHandle | null;
  mudflaps: MudflapHandle | null;
}

const DRIVER_SEAT_OFFSETS: Record<VehicleId, { x: number; y: number; z: number; scale: number }> = {
  'baja-truck': { x: -0.05, y: 0.34, z: 0.0, scale: 0.96 },
  'rally-buggy': { x: -0.14, y: 0.24, z: 0.0, scale: 0.92 },
  'armored-6x6': { x: 0.28, y: 0.56, z: 0.0, scale: 0.96 },
  'cyber-rover': { x: 0.04, y: 0.36, z: 0.0, scale: 0.94 },
  'sand-rail': { x: -0.08, y: 0.20, z: 0.0, scale: 0.92 },
};

export function buildDriverAssembly(
  vehicleId: VehicleId,
  accentColor: string,
  suitColorHex = '#1e293b'
): DriverRigHandle {
  const seat = DRIVER_SEAT_OFFSETS[vehicleId] ?? DRIVER_SEAT_OFFSETS['baja-truck'];
  const root = new THREE.Group();
  root.position.set(seat.x, seat.y, seat.z);
  root.scale.setScalar(seat.scale);

  const suitMat = new THREE.MeshStandardMaterial({
    color: suitColorHex,
    roughness: 0.72,
    metalness: 0.14,
  });
  const harnessMat = new THREE.MeshStandardMaterial({
    color: accentColor,
    roughness: 0.42,
    metalness: 0.25,
  });
  const helmetMat = new THREE.MeshPhysicalMaterial({
    color: '#f8fafc',
    roughness: 0.14,
    metalness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.06,
  });
  const visorMat = new THREE.MeshPhysicalMaterial({
    color: '#0f172a',
    emissive: accentColor,
    emissiveIntensity: 0.22,
    roughness: 0.06,
    metalness: 0.85,
    clearcoat: 1.0,
  });

  // Bucket seat backrest
  const seatMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.14, 0.54, 0.44),
    new THREE.MeshStandardMaterial({ color: '#0b0f17', roughness: 0.85 })
  );
  seatMesh.position.set(-0.22, 0.25, 0);
  seatMesh.rotation.z = 0.22;
  root.add(seatMesh);

  // Steering column + rim
  const col = new THREE.Mesh(
    new THREE.CylinderGeometry(0.022, 0.028, 0.34, 8),
    new THREE.MeshStandardMaterial({ color: '#334155', roughness: 0.4, metalness: 0.8 })
  );
  col.position.set(0.30, 0.28, 0);
  col.rotation.z = 0.92;
  root.add(col);

  const wheel = new THREE.Mesh(
    new THREE.TorusGeometry(0.125, 0.02, 8, 16),
    new THREE.MeshStandardMaterial({ color: '#111827', roughness: 0.6 })
  );
  wheel.position.set(0.20, 0.35, 0);
  wheel.rotation.y = Math.PI / 2;
  wheel.rotation.x = 0.35;
  root.add(wheel);

  // Torso pivot
  const torsoPivot = new THREE.Group();
  torsoPivot.position.set(-0.08, 0.06, 0);
  root.add(torsoPivot);

  const torso = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.40, 0.36), suitMat);
  torso.position.set(0, 0.21, 0);
  torso.castShadow = true;
  torsoPivot.add(torso);

  // 4-point racing harness straps
  for (const zOff of [-0.09, 0.09]) {
    const strap = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.36, 0.055), harnessMat);
    strap.position.set(0.01, 0.22, zOff);
    torsoPivot.add(strap);
  }

  // Shoulders + articulated driver arms reaching toward steering wheel
  const makeArm = (zSign: number): THREE.Group => {
    const armPivot = new THREE.Group();
    armPivot.position.set(0.04, 0.36, zSign * 0.20);
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.04, 0.26, 8), suitMat);
    upper.rotation.z = -Math.PI * 0.38;
    upper.position.set(0.10, -0.04, 0);
    const glove = new THREE.Mesh(
      new THREE.SphereGeometry(0.046, 8, 6),
      harnessMat
    );
    glove.position.set(0.24, -0.05, -zSign * 0.06);
    armPivot.add(upper, glove);
    torsoPivot.add(armPivot);
    return armPivot;
  };
  const leftArmPivot = makeArm(1);
  const rightArmPivot = makeArm(-1);

  // Head + Helmet + Iridescent Visor
  const headPivot = new THREE.Group();
  headPivot.position.set(0.02, 0.45, 0);
  torsoPivot.add(headPivot);

  const helmet = new THREE.Mesh(new THREE.SphereGeometry(0.16, 14, 12), helmetMat);
  helmet.position.set(0, 0.14, 0);
  helmet.scale.set(1.12, 1.0, 0.96);
  helmet.castShadow = true;
  headPivot.add(helmet);

  const chinBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.10, 0.22), helmetMat);
  chinBar.position.set(0.12, 0.09, 0);
  headPivot.add(chinBar);

  const visor = new THREE.Mesh(new THREE.BoxGeometry(0.10, 0.085, 0.24), visorMat);
  visor.position.set(0.135, 0.155, 0);
  headPivot.add(visor);

  const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.03, 0.05), harnessMat);
  stripe.position.set(-0.02, 0.29, 0);
  headPivot.add(stripe);

  let smoothTorsoZ = 0;
  let smoothHeadZ = 0;

  return {
    root,
    torsoPivot,
    headPivot,
    leftArmPivot,
    rightArmPivot,
    updateGForce: (ax: number, ay: number, throttle: number, brake: number, dt: number) => {
      const targetTorsoZ = Math.max(
        -0.26,
        Math.min(0.28, -ax * 0.016 + (throttle - brake) * 0.065)
      );
      const targetHeadZ = Math.max(-0.22, Math.min(0.22, targetTorsoZ * 0.72 - ay * 0.008));
      const rate = 1 - Math.exp(-Math.min(0.25, Math.max(0.001, dt)) * 12);
      smoothTorsoZ += (targetTorsoZ - smoothTorsoZ) * rate;
      smoothHeadZ += (targetHeadZ - smoothHeadZ) * rate;
      torsoPivot.rotation.z = smoothTorsoZ;
      headPivot.rotation.z = smoothHeadZ;
    },
  };
}

export function buildMechanicalSubassemblies(
  spec: VehicleSpec,
  chassisGroup: THREE.Group,
  steelMat: THREE.MeshStandardMaterial,
  chromeMat: THREE.MeshStandardMaterial,
  accentMat: THREE.MeshStandardMaterial,
  isGhost: boolean
): MechanicalExtrasResult {
  if (isGhost) {
    return { driver: null, mudflaps: null };
  }

  const mudflapMat = new THREE.MeshStandardMaterial({
    color: '#111827',
    roughness: 0.9,
    metalness: 0.06,
    side: THREE.DoubleSide,
  });

  // 1. Vehicle-specific mechanical chassis sub-assemblies
  if (spec.id === 'baja-truck') {
    // Intercooler core & skid-plate vents under front nose
    const intercooler = new THREE.Mesh(
      new THREE.BoxGeometry(0.12, 0.24, spec.chassisWidth * 0.52),
      chromeMat
    );
    intercooler.position.set(1.94, -0.02, 0);
    chassisGroup.add(intercooler);

    const skid = new THREE.Mesh(
      new THREE.BoxGeometry(0.9, 0.06, spec.chassisWidth * 0.56),
      steelMat
    );
    skid.position.set(1.68, -0.20, 0);
    skid.rotation.z = 0.26;
    chassisGroup.add(skid);
  } else if (spec.id === 'rally-buggy') {
    // Exposed rear intake trumpets & tubular gearbox truss
    for (const zOff of [-0.14, 0.14]) {
      const trumpet = new THREE.Mesh(
        new THREE.CylinderGeometry(0.065, 0.045, 0.26, 8),
        chromeMat
      );
      trumpet.position.set(-1.55, 0.56, zOff);
      trumpet.rotation.z = -0.35;
      chassisGroup.add(trumpet);
    }
  } else if (spec.id === 'armored-6x6') {
    // Heavy central bogie truss & undercarriage bash rail
    const rail = new THREE.Mesh(
      new THREE.BoxGeometry(3.8, 0.12, spec.chassisWidth * 0.42),
      steelMat
    );
    rail.position.set(-0.2, -0.24, 0);
    chassisGroup.add(rail);
  } else if (spec.id === 'cyber-rover') {
    // Undercarriage armored EV battery pack + active telemetry accent bars
    const battPack = new THREE.Mesh(
      new THREE.BoxGeometry(2.3, 0.14, spec.chassisWidth * 0.62),
      steelMat
    );
    battPack.position.set(0, -0.18, 0);
    chassisGroup.add(battPack);
    for (const zSide of [-1, 1]) {
      const glowBar = new THREE.Mesh(
        new THREE.BoxGeometry(1.75, 0.045, 0.05),
        accentMat
      );
      glowBar.position.set(0, -0.18, zSide * spec.chassisWidth * 0.32);
      chassisGroup.add(glowBar);
    }
  } else if (spec.id === 'sand-rail') {
    // Twin billet turbo snails & dry-sump tank
    for (const zSide of [-0.28, 0.28]) {
      const snail = new THREE.Mesh(
        new THREE.TorusGeometry(0.11, 0.048, 8, 14),
        chromeMat
      );
      snail.position.set(-1.62, 0.34, zSide);
      chassisGroup.add(snail);
    }
  }

  // 2. Flexible rear rubber mudflaps behind rear axle
  const rearWheel = spec.wheels[0];
  const pivots: THREE.Group[] = [];
  if (rearWheel) {
    const trackHalf = spec.chassisWidth * 0.48;
    for (const zSide of [-trackHalf, trackHalf]) {
      const pivot = new THREE.Group();
      pivot.position.set(rearWheel.localX - rearWheel.radius * 0.72, rearWheel.localY - 0.08, zSide);
      const flap = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.34, 0.32), mudflapMat);
      flap.position.set(-0.015, -0.17, 0);
      const reflector = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.06, 0.24), accentMat);
      reflector.position.set(-0.018, -0.27, 0);
      pivot.add(flap, reflector);
      chassisGroup.add(pivot);
      pivots.push(pivot);
    }
  }

  const mudflaps: MudflapHandle = {
    pivots,
    updateFlutter: (speedMs: number, groundedCount: number, timeSec: number) => {
      const speedNorm = Math.min(1, Math.abs(speedMs) / 28);
      const trailAngle = -0.15 - speedNorm * 0.72;
      for (let i = 0; i < pivots.length; i++) {
        const flutter =
          (groundedCount > 0 ? 0.09 : 0.04) *
          speedNorm *
          Math.sin(timeSec * (18 + speedNorm * 20) + i * 1.4);
        pivots[i].rotation.z = trailAngle + flutter;
      }
    },
  };

  // 3. 3D Animated Driver inside cockpit
  const driver = buildDriverAssembly(spec.id, spec.accentColor);
  chassisGroup.add(driver.root);

  return { driver, mudflaps };
}
