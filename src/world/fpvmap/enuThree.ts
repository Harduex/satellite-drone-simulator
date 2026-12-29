import * as THREE from 'three';
import { quatRotateVectorInto, type DroneState, type Vector3 } from '../../core/physics/types';

const BODY_RIGHT: Vector3 = { x: 1, y: 0, z: 0 };
const BODY_FORWARD: Vector3 = { x: 0, y: 1, z: 0 };
const BODY_UP: Vector3 = { x: 0, y: 0, z: 1 };

const scratchRight: Vector3 = { x: 0, y: 0, z: 0 };
const scratchForward: Vector3 = { x: 0, y: 0, z: 0 };
const scratchUp: Vector3 = { x: 0, y: 0, z: 0 };
const scratchTiltedForward: Vector3 = { x: 0, y: 0, z: 0 };
const scratchTiltedUp: Vector3 = { x: 0, y: 0, z: 0 };

const scratchThreeRight = new THREE.Vector3();
const scratchThreeUp = new THREE.Vector3();
const scratchThreeBack = new THREE.Vector3();
const scratchBasis = new THREE.Matrix4();

/** Convert local ENU (+X East, +Y North, +Z Up) to Three.js Y-up (+X East, +Y Up, -Z North). */
export function enuToThreeVec3<T extends { x: number; y: number; z: number }>(
  enu: Vector3,
  out: T,
): T {
  out.x = enu.x;
  out.y = enu.z;
  out.z = -enu.y;
  return out;
}

/** Convert Three.js Y-up (+X East, +Y Up, -Z North) to local ENU (+X East, +Y North, +Z Up). */
export function threeToEnuVec3(
  three: { x: number; y: number; z: number },
  out: Vector3,
): Vector3 {
  out.x = three.x;
  out.y = -three.z;
  out.z = three.y;
  return out;
}

/**
 * Convert clockwise compass headingDeg (0 = North +Y_enu, 90 = East +X_enu)
 * to ENU right-handed yaw radians around +Z (positive yaw turns CCW/left).
 */
export function headingDegToEnuYawRad(headingDeg: number): number {
  return -(headingDeg * Math.PI) / 180;
}

/**
 * Convert ENU DroneState + upward FPV camera tilt (degrees) into Three.js camera position
 * and orientation quaternion without per-frame allocations.
 */
export function dronePoseToThreeCamera(
  state: DroneState,
  tiltDegrees: number,
  posOut: THREE.Vector3,
  quatOut: THREE.Quaternion,
): void {
  enuToThreeVec3(state.position, posOut);

  quatRotateVectorInto(state.quaternion, BODY_RIGHT, scratchRight);
  quatRotateVectorInto(state.quaternion, BODY_FORWARD, scratchForward);
  quatRotateVectorInto(state.quaternion, BODY_UP, scratchUp);

  const tiltRad = (tiltDegrees * Math.PI) / 180;
  const c = Math.cos(tiltRad);
  const s = Math.sin(tiltRad);

  scratchTiltedForward.x = scratchForward.x * c + scratchUp.x * s;
  scratchTiltedForward.y = scratchForward.y * c + scratchUp.y * s;
  scratchTiltedForward.z = scratchForward.z * c + scratchUp.z * s;

  scratchTiltedUp.x = -scratchForward.x * s + scratchUp.x * c;
  scratchTiltedUp.y = -scratchForward.y * s + scratchUp.y * c;
  scratchTiltedUp.z = -scratchForward.z * s + scratchUp.z * c;

  enuToThreeVec3(scratchRight, scratchThreeRight);
  enuToThreeVec3(scratchTiltedUp, scratchThreeUp);
  enuToThreeVec3(scratchTiltedForward, scratchThreeBack);
  scratchThreeBack.negate();

  scratchBasis.makeBasis(scratchThreeRight, scratchThreeUp, scratchThreeBack);
  quatOut.setFromRotationMatrix(scratchBasis);
}
