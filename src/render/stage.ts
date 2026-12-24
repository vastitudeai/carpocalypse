import * as THREE from 'three';
import { buildCliffs } from '../sim/cliffs';
import { MAPS, trackOf, type MapId } from '../sim/maps';
import { buildProps, type Prop } from '../sim/props';
import type { Track } from '../sim/track';
import type { V3 } from '../sim/vec';
import { Particles } from './fx';
import { buildClutter, buildCliffScenery, buildDressing, buildGround, buildScenery, buildSky, buildStrips } from './land';
import { Shade } from './rock';
import { buildAlps, buildPiste, buildTiles } from './snow';
import { buildWater, groundPicture } from './water';

/** Everything that is drawn for one map, apart from the vehicles. */
export interface Stage {
  id: MapId;
  track: Track;
  props: Prop[];
  shade: Shade;
  fx: Particles;
  group: THREE.Group;
  sky: THREE.Group;
  scenery: ReturnType<typeof buildScenery>;
  /** Where a waterfall lands, if there is one. */
  foot: V3 | null;
  /** Gets the ground around a place ready at once, for when the camera jumps there. */
  arrive: (eye: THREE.Vector3) => void;
  tick: (t: number, dt: number, camera: THREE.Camera) => void;
  dispose: () => void;
}

export function buildStage(id: MapId, phone: boolean): Stage {
  const track = trackOf(id);
  const props = buildProps(track);
  const cliffs = buildCliffs(track);
  const shade = new Shade(track, cliffs);
  const bed = groundPicture(track);
  const long = !!MAPS[id].net;
  const scenery = buildScenery(props, shade, phone, long);
  const strips = buildStrips(track);
  const fx = new Particles(phone ? 600 : 1600, bed, track.world);
  const group = new THREE.Group();
  group.add(scenery.group, strips.group, fx.mesh);
  const parts = long ? wide() : canyon();
  group.add(...parts.add);

  function canyon(): { add: THREE.Object3D[]; sky: THREE.Group; foot: V3 | null; arrive: Stage['arrive']; tick: (t: number, camera: THREE.Camera) => void } {
    const sky = buildSky();
    const water = buildWater(track, cliffs, props, shade, bed);
    const dressing = buildDressing(track);
    const clutter = buildClutter(track, phone ? 5000 : 14000, phone ? 60 : 170);
    const ground = buildGround(track, shade);
    if (phone) for (const m of ground.children) m.castShadow = false;
    return {
      add: [sky, ground, buildCliffScenery(cliffs, shade, phone), water.mesh, dressing.group, clutter.group], sky, foot: dressing.foot, arrive: () => {},
      tick: (t, camera) => {
        water.tick(t);
        dressing.tick(t);
        clutter.tick(camera.position);
        sky.position.set(camera.position.x * 0.8, 0, camera.position.z * 0.8);
      },
    };
  }
  function wide(): ReturnType<typeof canyon> {
    const sky = buildAlps();
    const tiles = buildTiles(track, shade, phone ? 150 : 260);
    const reach = phone ? 330 : 620;
    const summit = track.main.samples[0].y;
    return {
      add: [sky, tiles.group, buildPiste(track)], sky, foot: null, arrive: (eye) => tiles.tick(eye, true),
      tick: (_, camera) => {
        tiles.tick(camera.position);
        sky.position.copy(camera.position);
        // From the top people look down on the other mountains. From the bottom they look up at them.
        sky.position.y -= 190 * Math.min(1, camera.position.y / summit);
        // Only what is near is drawn, because the map is several kilometres long.
        for (const m of scenery.group.children as THREE.InstancedMesh[]) m.visible = m.boundingSphere!.distanceToPoint(camera.position) < reach;
      },
    };
  }
  return {
    id, track, props, shade, fx, group, scenery, sky: parts.sky, foot: parts.foot, arrive: parts.arrive,
    tick: (t, dt, camera) => {
      parts.tick(t, camera);
      strips.tick(t);
      scenery.tick(t);
      fx.tick(dt, camera);
    },
    dispose: () => {
      group.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
      bed.dispose();
    },
  };
}
