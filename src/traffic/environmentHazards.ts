import type { Point3 } from './TrafficTypes';

export interface MovingVehicleHazard {
  readonly position: Point3;
  readonly heading: number;
  readonly speed: number;
  readonly length: number;
}

export function computeVehicleHazardDistance(
  carPos: Point3,
  carHeading: number,
  carLength: number,
  dronePos: Point3 | null,
  pedestrians: readonly Point3[],
): number {
  const sinH = Math.sin(carHeading);
  const cosH = Math.cos(carHeading);
  const bumper = carLength / 2;
  let min = Infinity;

  const checkPoint = (p: Point3): void => {
    const dx = p.x - carPos.x;
    const dy = p.y - carPos.y;
    const dz = Math.abs(p.z - carPos.z);
    if (dz > 3.2) return;
    const fwd = dx * sinH + dy * cosH - bumper;
    if (fwd < 0.5 || fwd > 11) return;
    const lat = Math.abs(dx * cosH - dy * sinH);
    if (lat <= 2.2 && fwd < min) min = fwd;
  };

  for (let i = 0; i < pedestrians.length; i++) {
    checkPoint(pedestrians[i]!);
  }
  if (dronePos) checkPoint(dronePos);
  return min;
}

export function findOncomingVehicleHeading(
  pedPos: Point3,
  vehicles: readonly MovingVehicleHazard[],
): number | null {
  for (let i = 0; i < vehicles.length; i++) {
    const v = vehicles[i]!;
    if (v.speed <= 0.8) continue;
    const dx = pedPos.x - v.position.x;
    const dy = pedPos.y - v.position.y;
    const dz = Math.abs(pedPos.z - v.position.z);
    if (dz > 3.5) continue;
    const fwd = dx * Math.sin(v.heading) + dy * Math.cos(v.heading);
    const lat = Math.abs(dx * Math.cos(v.heading) - dy * Math.sin(v.heading));
    if (fwd >= v.length / 2 && fwd <= 11 && lat <= 2.6) {
      return Math.atan2(v.position.x - pedPos.x, v.position.y - pedPos.y);
    }
  }
  return null;
}

export function findSocialIdleHeading(
  pedId: number,
  pedPos: Point3,
  peers: readonly { id: number; position: Point3; speed: number }[],
): number | null {
  let best: { id: number; position: Point3; speed: number } | null = null;
  let bestDist = Infinity;
  for (let i = 0; i < peers.length; i++) {
    const peer = peers[i]!;
    if (peer.id === pedId || peer.speed >= 0.25) continue;
    const dx = peer.position.x - pedPos.x;
    const dy = peer.position.y - pedPos.y;
    const d = Math.hypot(dx, dy);
    if (d > 3.5 || d < 0.4) continue;
    if (d < bestDist) {
      bestDist = d;
      best = peer;
    }
  }
  if (!best) return null;
  return Math.atan2(best.position.x - pedPos.x, best.position.y - pedPos.y);
}
