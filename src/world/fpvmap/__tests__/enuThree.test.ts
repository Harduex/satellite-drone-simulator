import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { createDefaultDroneState, quatFromEuler } from '../../../core/physics/types';
import {
  enuToThreeVec3,
  threeToEnuVec3,
  headingDegToEnuYawRad,
  dronePoseToThreeCamera,
} from '../enuThree';

describe('enuThree', () => {
  it('round-trips ENU and Three.js Y-up coordinates accurately', () => {
    const enu = { x: 12.5, y: 40, z: 7.25 };
    const three = enuToThreeVec3(enu, { x: 0, y: 0, z: 0 });
    expect(three).toEqual({ x: 12.5, y: 7.25, z: -40 });

    const back = threeToEnuVec3(three, { x: 0, y: 0, z: 0 });
    expect(back).toEqual({ x: 12.5, y: 40, z: 7.25 });
  });

  it('converts clockwise compass headingDeg to ENU yaw radians', () => {
    expect(headingDegToEnuYawRad(0)).toBeCloseTo(0, 6);
    expect(headingDegToEnuYawRad(90)).toBeCloseTo(-Math.PI / 2, 6);
    expect(headingDegToEnuYawRad(180)).toBeCloseTo(-Math.PI, 6);
    expect(headingDegToEnuYawRad(270)).toBeCloseTo(-3 * Math.PI / 2, 6);
  });

  it('maps level ENU drone facing North (0 deg) to Three.js camera looking along -Z with +Y up', () => {
    const state = createDefaultDroneState({ x: 5, y: 10, z: 3 });
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    dronePoseToThreeCamera(state, 0, pos, quat);

    expect(pos.x).toBeCloseTo(5, 5);
    expect(pos.y).toBeCloseTo(3, 5);
    expect(pos.z).toBeCloseTo(-10, 5);

    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
    expect(forward.x).toBeCloseTo(0, 5);
    expect(forward.y).toBeCloseTo(0, 5);
    expect(forward.z).toBeCloseTo(-1, 5);
    expect(up.x).toBeCloseTo(0, 5);
    expect(up.y).toBeCloseTo(1, 5);
    expect(up.z).toBeCloseTo(0, 5);
  });

  it('maps clockwise 90 deg East heading to Three.js camera looking along +X', () => {
    const state = createDefaultDroneState({ x: 0, y: 0, z: 2 });
    state.quaternion = quatFromEuler(0, 0, headingDegToEnuYawRad(90));
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    dronePoseToThreeCamera(state, 0, pos, quat);

    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
    expect(forward.x).toBeCloseTo(1, 5);
    expect(forward.y).toBeCloseTo(0, 5);
    expect(forward.z).toBeCloseTo(0, 5);
  });

  it('applies upward FPV camera tilt in degrees', () => {
    const state = createDefaultDroneState({ x: 0, y: 0, z: 2 });
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    dronePoseToThreeCamera(state, 30, pos, quat);

    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(quat);
    expect(forward.x).toBeCloseTo(0, 5);
    expect(forward.y).toBeCloseTo(Math.sin(Math.PI / 6), 5);
    expect(forward.z).toBeCloseTo(-Math.cos(Math.PI / 6), 5);
  });
});
