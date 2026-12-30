import type { Point3 } from '../traffic/TrafficTypes';
import { poseOnEdge } from '../traffic/RoadGraph';
import {
    findOncomingVehicleHeading,
    findSocialIdleHeading,
    type MovingVehicleHazard,
} from '../traffic/environmentHazards';
import { PEDESTRIANS, PEDESTRIAN_MODELS } from './PedestrianConfig';
import type { PedestrianBehaviorState, PedestrianFrame, WalkingEdge, WalkingGraph } from './PedestrianTypes';
const REACT_RADIUS = 14;
const AWARENESS_RADIUS = 22;
export class PedestrianSimulation {
    private graph: WalkingGraph = { edges: new Map() };
    private edges: WalkingEdge[] = [];
    private people: PedestrianFrame[] = [];
    private center: Point3 = { x: 0, y: 0, z: 0 };
    private dronePosition: Point3 | null = null;
    private vehicleHazards: readonly MovingVehicleHazard[] = [];
    private randomState = 73;
    private nextId = 0;
    private populationTime = 0;
    private blockedTimers = new Map<number, number>();
    private random(): number { this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0; return this.randomState / 4294967296; }
    private pickMovementState(baseSpeed: number): PedestrianBehaviorState {
        return baseSpeed < 1.25 ? 'stroll' : 'walk';
    }
    setGraph(graph: WalkingGraph): void {
        this.graph = graph;
        this.edges = [...graph.edges.values()];
        this.people = this.people.filter(p => graph.edges.has(p.edgeId));
        if (this.people.length === 0 && this.edges.length > 0)
            this.populate();
    }
    setCenter(center: Point3): void { this.center = { ...center }; }
    setDronePosition(pos: Point3 | null): void { this.dronePosition = pos ? { ...pos } : null; }
    setVehicleHazards(vehicles: readonly MovingVehicleHazard[]): void { this.vehicleHazards = vehicles; }
    reset(center: Point3): void { this.center = { ...center }; this.people = []; this.blockedTimers.clear(); this.populationTime = 0; }
    getFrames(): readonly PedestrianFrame[] { return this.people; }
    private nearby(p: Point3): boolean { return Math.hypot(p.x - this.center.x, p.y - this.center.y) <= PEDESTRIANS.radius; }
    step(delta: number): void {
        if (!Number.isFinite(delta) || delta <= 0)
            return;
        delta = Math.min(PEDESTRIANS.step, delta);
        const idlePeers = this.people.map(p => ({ id: p.id, position: p.current.position, speed: p.speed }));
        const survivors: PedestrianFrame[] = [];
        for (const person of this.people) {
            const edge = this.graph.edges.get(person.edgeId);
            if (!edge || !this.nearby(person.current.position))
                continue;
            person.previous = person.current;
            person.previousWalked = person.walked;

            const baseSpeed = person.baseSpeed ?? (person.speed > 0.1 ? person.speed : 1.15);
            person.baseSpeed = baseSpeed;
            let state: PedestrianBehaviorState = person.behaviorState ?? (person.speed < 0.25 ? 'idle' : this.pickMovementState(baseSpeed));
            let timer = (person.stateTimer ?? 12) - delta;

            const drone = this.dronePosition;
            const droneDist = drone !== null
                ? Math.hypot(
                    person.current.position.x - drone.x,
                    person.current.position.y - drone.y,
                    person.current.position.z + 0.9 - drone.z,
                )
                : Infinity;
            const droneClose = droneDist <= REACT_RADIUS;
            const oncomingCarHeading = this.vehicleHazards.length > 0
                ? findOncomingVehicleHeading(person.current.position, this.vehicleHazards)
                : null;
            let overrideHeading: number | null = null;

            if (droneClose) {
                state = 'react';
                person.speed = 0;
                overrideHeading = Math.atan2(
                    drone!.x - person.current.position.x,
                    drone!.y - person.current.position.y,
                );
            } else if (oncomingCarHeading !== null) {
                state = 'yield';
                person.speed = 0;
                overrideHeading = oncomingCarHeading;
            } else if (state === 'react' || state === 'yield') {
                state = this.pickMovementState(baseSpeed);
                person.speed = baseSpeed;
                timer = 6 + this.random() * 10;
            } else if (timer <= 0) {
                if (state === 'idle') {
                    state = this.pickMovementState(baseSpeed);
                    person.speed = baseSpeed;
                    timer = 8 + this.random() * 14;
                } else if (this.random() < 0.35) {
                    state = 'idle';
                    person.speed = 0;
                    timer = 3 + this.random() * 4;
                } else {
                    state = this.pickMovementState(baseSpeed);
                    person.speed = baseSpeed;
                    timer = 8 + this.random() * 12;
                }
            } else if (state !== 'idle' && droneDist <= AWARENESS_RADIUS) {
                // Slow cautiously when a drone approaches within outer awareness ring.
                person.speed = Math.min(baseSpeed, 0.9);
                state = 'stroll';
            } else if (state !== 'idle' && person.speed > 0 && person.speed < baseSpeed - 0.05) {
                person.speed = baseSpeed;
                state = this.pickMovementState(baseSpeed);
            }

            if (state === 'idle' && overrideHeading === null) {
                overrideHeading = findSocialIdleHeading(person.id, person.current.position, idlePeers);
            }
            person.behaviorState = state;
            person.stateTimer = timer;

            let distance = person.distance + person.speed * delta, next = edge;
            if (distance >= edge.length) {
                const outgoing = edge.outgoing.map(id => this.graph.edges.get(id)).filter((e): e is WalkingEdge => !!e);
                if (!outgoing.length) {
                    if (edge.pendingContinuation) {
                        distance = edge.length;
                    }
                    else
                        continue;
                }
                else {
                    next = outgoing[Math.floor(this.random() * outgoing.length)]!;
                    distance -= edge.length;
                }
            }
            const pose = poseOnEdge(next, distance);
            if (overrideHeading !== null) {
                pose.heading = overrideHeading;
            }
            if (!this.nearby(pose.position))
                continue;
            // Avoid walking into a same-direction or stationary person ahead, while allowing
            // head-on pedestrians to pass smoothly and stepping past stationary blockers after 1.5s.
            const sinH = Math.sin(pose.heading);
            const cosH = Math.cos(pose.heading);
            const blockedTimer = this.blockedTimers.get(person.id) ?? 0;
            const crowded = person.speed > 0 && blockedTimer < 1.5 && this.people.some(other => {
                if (other.id === person.id) return false;
                if (Math.hypot(other.current.position.x - pose.position.x, other.current.position.y - pose.position.y) >= .8)
                    return false;
                const fwd = (other.current.position.x - person.current.position.x) * sinH
                    + (other.current.position.y - person.current.position.y) * cosH;
                if (fwd <= 0.05) return false;
                const headingDot = Math.cos(other.current.heading - pose.heading);
                return other.speed < 0.2 || headingDot > 0.15;
            });
            if (crowded) {
                this.blockedTimers.set(person.id, blockedTimer + delta);
            } else {
                this.blockedTimers.delete(person.id);
                person.walked += Math.hypot(pose.position.x - person.current.position.x, pose.position.y - person.current.position.y);
                person.current = pose;
                person.distance = distance;
                person.edgeId = next.id;
            }
            survivors.push(person);
        }
        if (this.blockedTimers.size > survivors.length) {
            const alive = new Set(survivors.map(p => p.id));
            for (const id of this.blockedTimers.keys()) {
                if (!alive.has(id)) this.blockedTimers.delete(id);
            }
        }
        this.people = survivors;
        this.populationTime += delta;
        if (this.populationTime >= .1) {
            this.populationTime %= .1;
            this.populate();
        }
    }
    private populate(): void {
        const near = this.edges.filter(e => this.nearby(poseOnEdge(e, e.length / 2).position));
        const target = Math.min(PEDESTRIANS.people, Math.floor(near.reduce((sum, e) => sum + e.length, 0) / 2 / PEDESTRIANS.spacing));
        if (this.people.length >= target) {
            if (this.people.length > target) {
                // Evict the farthest pedestrian beyond 80m so nearby pedestrians never vanish in front of the player.
                let farIdx = -1;
                let farDist = 80;
                for (let i = 0; i < this.people.length; i++) {
                    const p = this.people[i]!.current.position;
                    const d = Math.hypot(p.x - this.center.x, p.y - this.center.y);
                    if (d > farDist) {
                        farDist = d;
                        farIdx = i;
                    }
                }
                if (farIdx >= 0) this.people.splice(farIdx, 1);
            }
            return;
        }
        for (let attempt = 0; attempt < 32 && near.length && this.people.length < target; attempt++) {
            const edge = near[Math.floor(this.random() * near.length)]!, distance = this.random() * edge.length, pose = poseOnEdge(edge, distance);
            if (!this.nearby(pose.position) || this.people.some(p => Math.hypot(p.current.position.x - pose.position.x, p.current.position.y - pose.position.y) < 2))
                continue;
            const baseSpeed = 0.85 + this.random() * 0.75;
            const state = this.pickMovementState(baseSpeed);
            this.people.push({
                id: this.nextId++,
                edgeId: edge.id,
                distance,
                speed: baseSpeed,
                baseSpeed,
                behaviorState: state,
                stateTimer: 8 + this.random() * 14,
                modelIndex: Math.floor(this.random() * PEDESTRIAN_MODELS.length),
                colorIndex: Math.floor(this.random() * 6),
                previous: pose,
                current: pose,
                walked: 0,
                previousWalked: 0,
            });
        }
    }
}
