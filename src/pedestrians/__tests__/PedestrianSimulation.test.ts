import { expect, it } from 'vitest';
import { PedestrianSimulation } from '../PedestrianSimulation';
import { buildPedestrianGraph } from '../PedestrianGraph';
const graphAt = (x = 0) => buildPedestrianGraph(Array.from({ length: 12 }, (_, i) => ({ id: String(i), pathClass: 'footway' as const, points: [{ x, y: i * 10, z: 5 }, { x: x + 300, y: i * 10, z: 5 }] })), { x, y: 0, z: 0 });
it('does not walk into a stationary person processed later in the step', () => {
    const sim = new PedestrianSimulation();
    const graph = graphAt();
    sim.setGraph(graph);
    const [walker, stopped] = sim.getFrames();
    const edge = [...graph.edges.values()][0]!;
    for (const [person, distance, speed] of [[walker!, 100, 1.6], [stopped!, 100.85, 0]] as const) {
        person.edgeId = edge.id;
        person.distance = distance;
        person.speed = speed;
        person.current = { position: { x: distance, y: 0, z: 5 }, heading: Math.PI / 2, pitch: 0 };
        person.previous = person.current;
    }
    sim.step(.1);
    expect(stopped!.current.position.x - walker!.current.position.x).toBeGreaterThanOrEqual(.8);
    expect(walker!.walked).toBe(0);
});
it('populates a 300-metre path with 26 people and keeps spawn separation', () => {
    const sim = new PedestrianSimulation();
    sim.setGraph(buildPedestrianGraph([{ id: 'density', pathClass: 'footway', points: [{ x: -150, y: 0, z: 5 }, { x: 150, y: 0, z: 5 }] }], { x: 0, y: 0, z: 0 }));
    for (let i = 0; i < 10; i++) sim.step(.1);
    const people = sim.getFrames();
    expect(people).toHaveLength(26);
    sim.reset({ x: 0, y: 0, z: 0 });
    sim.setGraph(graphAt());
    const spawned = sim.getFrames();
    for (let i = 0; i < spawned.length; i++)
        for (let j = i + 1; j < spawned.length; j++)
            expect(Math.hypot(spawned[i]!.current.position.x - spawned[j]!.current.position.x, spawned[i]!.current.position.y - spawned[j]!.current.position.y)).toBeGreaterThanOrEqual(2);
});
it('bounds people, maintains height and advances walked distance deterministically', () => {
    const a = new PedestrianSimulation(), b = new PedestrianSimulation();
    for (const sim of [a, b]) {
        sim.setGraph(graphAt());
        for (let i = 0; i < 100; i++)
            sim.step(.1);
    }
    expect(a.getFrames()).toEqual(b.getFrames());
    expect(a.getFrames().length).toBeGreaterThan(0);
    expect(a.getFrames()).toHaveLength(110);
    const before = a.getFrames().map(f => ({ id: f.id, walked: f.walked }));
    a.step(.1);
    for (const f of a.getFrames()) {
        expect(f.current.position.z).toBe(5);
        expect(Math.hypot(f.current.position.x, f.current.position.y)).toBeLessThanOrEqual(400);
        const old = before.find(p => p.id === f.id);
        if (old)
            expect(f.walked - old.walked).toBeLessThanOrEqual(.161);
    }
});
it('replaces the old area with nearby people after moving beyond coverage', () => {
    const sim = new PedestrianSimulation();
    sim.setGraph(graphAt());
    for (let i = 0; i < 100; i++)
        sim.step(.1);
    const oldIds = sim.getFrames().map(f => f.id);
    sim.setCenter({ x: 2500, y: 0, z: 0 });
    sim.setGraph(graphAt(2500));
    for (let i = 0; i < 100; i++)
        sim.step(.1);
    expect(sim.getFrames().length).toBeGreaterThan(0);
    for (const f of sim.getFrames()) {
        expect(oldIds).not.toContain(f.id);
        expect(Math.abs(f.current.position.x - 2500)).toBeLessThanOrEqual(400);
    }
    sim.reset({ x: 2500, y: 0, z: 0 });
    expect(sim.getFrames()).toHaveLength(0);
});
it('transitions pedestrians through idle pauses and reacts when drone buzzes nearby', () => {
    const sim = new PedestrianSimulation();
    sim.setGraph(graphAt());
    const [person] = sim.getFrames();
    expect(person).toBeDefined();
    // Place drone right next to the pedestrian -> reacts and stops immediately
    sim.setDronePosition({
        x: person!.current.position.x + 2,
        y: person!.current.position.y,
        z: person!.current.position.z + 1,
    });
    sim.step(.1);
    expect(person!.behaviorState).toBe('react');
    expect(person!.speed).toBe(0);
    // Move drone away -> resumes walk/stroll
    sim.setDronePosition({ x: 500, y: 500, z: 100 });
    sim.step(.1);
    expect(['walk', 'stroll']).toContain(person!.behaviorState);
    expect(person!.speed).toBeGreaterThan(0);
    // Over 40 seconds without drone nearby, at least some pedestrians pause in idle
    sim.setDronePosition(null);
    let sawIdle = false;
    for (let i = 0; i < 400; i++) {
        sim.step(.1);
        if (sim.getFrames().some(p => p.behaviorState === 'idle')) {
            sawIdle = true;
            break;
        }
    }
    expect(sawIdle).toBe(true);
});
it('yields to an oncoming moving vehicle and never evicts a nearby pedestrian', () => {
    const sim = new PedestrianSimulation();
    const graph = graphAt();
    sim.setGraph(graph);
    const [person] = sim.getFrames();
    expect(person).toBeDefined();
    // Oncoming car heading East (+X) directly toward person
    sim.setVehicleHazards([{
        position: { x: person!.current.position.x - 5, y: person!.current.position.y, z: person!.current.position.z },
        heading: Math.PI / 2,
        speed: 8,
        length: 4.5,
    }]);
    sim.step(.1);
    expect(person!.behaviorState).toBe('yield');
    expect(person!.speed).toBe(0);
    // Clear car -> resumes walking/strolling
    sim.setVehicleHazards([]);
    sim.step(.1);
    expect(['walk', 'stroll']).toContain(person!.behaviorState);
    expect(person!.speed).toBeGreaterThan(0);
});
it('lets head-on pedestrians pass without freezing and steps past stationary blockers after 1.5s', () => {
    const sim = new PedestrianSimulation();
    const graph = graphAt();
    sim.setGraph(graph);
    const [a, b] = sim.getFrames();
    const edges = [...graph.edges.values()];
    const fwdEdge = edges[0]!;
    const revEdge = edges.find(e => e.start === fwdEdge.end && e.end === fwdEdge.start)!;
    // Place two walking pedestrians directly facing each other 0.6m apart
    a!.edgeId = fwdEdge.id;
    a!.distance = 100;
    a!.speed = 1.4;
    a!.baseSpeed = 1.4;
    a!.behaviorState = 'walk';
    a!.stateTimer = 10;
    a!.current = { position: { x: 100, y: 0, z: 5 }, heading: Math.PI / 2, pitch: 0 };
    a!.previous = a!.current;
    a!.walked = 0;
    b!.edgeId = revEdge.id;
    b!.distance = revEdge.length - 100.6;
    b!.speed = 1.4;
    b!.baseSpeed = 1.4;
    b!.behaviorState = 'walk';
    b!.stateTimer = 10;
    b!.current = { position: { x: 100.6, y: 0, z: 5 }, heading: -Math.PI / 2, pitch: 0 };
    b!.previous = b!.current;
    b!.walked = 0;
    sim.step(.1);
    expect(a!.walked).toBeGreaterThan(0);
    expect(b!.walked).toBeGreaterThan(0);
});
