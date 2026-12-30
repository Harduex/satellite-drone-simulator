import type { Point3 } from '../traffic/TrafficTypes';
import { poseOnEdge } from '../traffic/RoadGraph';
import { PEDESTRIANS, PEDESTRIAN_MODELS } from './PedestrianConfig';
import type { PedestrianBehaviorState, PedestrianFrame, WalkingEdge, WalkingGraph } from './PedestrianTypes';
const REACT_RADIUS = 14;
export class PedestrianSimulation {
    private graph: WalkingGraph = { edges: new Map() };
    private edges: WalkingEdge[] = [];
    private people: PedestrianFrame[] = [];
    private center: Point3 = { x: 0, y: 0, z: 0 };
    private dronePosition: Point3 | null = null;
    private randomState = 73;
    private nextId = 0;
    private populationTime = 0;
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
    reset(center: Point3): void { this.center = { ...center }; this.people = []; this.populationTime = 0; }
    getFrames(): readonly PedestrianFrame[] { return this.people; }
    private nearby(p: Point3): boolean { return Math.hypot(p.x - this.center.x, p.y - this.center.y) <= PEDESTRIANS.radius; }
    step(delta: number): void {
        if (!Number.isFinite(delta) || delta <= 0)
            return;
        delta = Math.min(PEDESTRIANS.step, delta);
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
            const droneClose = drone !== null
                && Math.hypot(
                    person.current.position.x - drone.x,
                    person.current.position.y - drone.y,
                    person.current.position.z + 0.9 - drone.z,
                ) <= REACT_RADIUS;

            if (droneClose) {
                state = 'react';
                person.speed = 0;
            } else if (state === 'react') {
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
            if (!this.nearby(pose.position))
                continue;
            // Narrow mapped centerlines cannot support passing crowds safely.
            const crowded = this.people.some(other => other.id !== person.id && Math.hypot(other.current.position.x - pose.position.x, other.current.position.y - pose.position.y) < .8);
            if (!crowded) {
                person.walked += Math.hypot(pose.position.x - person.current.position.x, pose.position.y - person.current.position.y);
                person.current = pose;
                person.distance = distance;
                person.edgeId = next.id;
            }
            survivors.push(person);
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
            if (this.people.length > target)
                this.people.pop();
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
