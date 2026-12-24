import type { Cliff } from '../cliffs';
import type { PropKind, PropShape } from '../props';
import type { Track } from '../track';

/** A place that a road goes through. X runs from left to right, and Z runs towards the viewer. The height comes last. */
export type P = [x: number, z: number, y: number];

export interface Jump {
  /** The take-off is at the point of the road that is nearest to here. */
  at: P;
  gap: number;
  ramp: number;
  rise: number;
  landRise: number;
  land: number;
}

export interface Road {
  points: P[];
  /** Half of its width. */
  half: number;
}

/** A second way round. It leaves the main road and joins it again further on, and it may not cross the start of the lap. */
export interface Branch extends Road {
  name: string;
  jump?: Jump;
}

/** What is known about one corner of the ground when it is painted. */
export interface Spot {
  x: number;
  z: number;
  y: number;
  /** How much road there is, from 0 to 1. */
  road: number;
  /** How far away the middle of the river is. It is Infinity when there is no river. */
  river: number;
  /** The lap position of the main road near here, or -1 when that road is far away. */
  s: number;
  /** For each branch, whether it is near here. */
  branch: boolean[];
}

/** A boost strip lies on the main road at `s`, or on a branch a number of metres before its jump. */
export type Strip = { lane: number; top: number } & ({ s: number } | { branch: number; beforeJump: number });

/** What a map gets to place its scenery with. */
export interface Scatter {
  track: Track;
  /** The seeded random numbers. Use only these, so that every machine places the same things. */
  r: () => number;
  /** How far a point is from the edge of the nearest road. It is negative on the road. */
  roadDist: (x: number, z: number) => number;
  slope: (x: number, z: number) => number;
  /** True where a stone stack covers the ground. */
  covered: (x: number, z: number) => boolean;
  /** Puts one thing on the ground, sunk in by `sink` metres. It takes two random numbers, for the turn and the variant. */
  add: (kind: PropKind, x: number, z: number, scale: number, sink?: number) => void;
  /** Puts one thing exactly as given. */
  put: (kind: PropKind, x: number, z: number, yaw: number, scale?: number) => void;
}

/** What the tyres roll on, for their sound. */
export type Surface = 'dirt' | 'mud' | 'snow' | 'ice';

/** One stretch of road between two places where roads split or join. */
export interface Way {
  name: string;
  /** The colour of the posts beside it. */
  mark: 'none' | 'red' | 'black' | 'park' | 'cut';
  from: string;
  to: string;
  /** Points that lie close together, with the height of the road at each of them. */
  points: P[];
  half: number;
  /** Ramps that throw everybody into the air. `d` is how many metres along the way the lip is. */
  kickers?: { d: number; rise: number; ramp: number; land: number }[];
  /** A hole in the road that has to be jumped. */
  gap?: { d: number; length: number; ramp: number; rise: number };
  /** The stretch where the ground falls away on both sides. */
  ledge?: [from: number, to: number];
  /** The stretch that is a bridge. */
  deck?: [from: number, to: number];
  strips?: { d: number; lane: number; top: number }[];
  /** How much bots like this way, compared with the others that leave from the same place. It is 1 when it is left out. */
  pull?: number;
}

/** Roads that lead one way, from a start to a finish, and split and join on the way. */
export interface Net {
  ways: Way[];
  /** How far along the race each place is, in metres. The first way starts at 0. */
  places: Record<string, number>;
  /** Where the finish line is, in the same metres. */
  finish: number;
}

/** Everything about a map that the race itself needs. It has no browser code, because the server uses it too. */
export interface MapData {
  name: string;
  /** One line about it, for the map screen. */
  line: string;
  /** Half of the size of the land, along X and Z, in whole metres. */
  half: [x: number, z: number];
  /** The roads of a one-way map. The lap, its bumps, its branches and `strips` are not used then. */
  net?: Net;
  /** How well tyres hold, from 0 to 1. It is 1 everywhere when it is left out. */
  grip?: (x: number, z: number) => number;
  /** The lap. It is a closed loop, and its first point is where lap position 0 is. */
  main: Road;
  /** Extra height along the lap, for waves and small jumps. */
  bumps?: (s: number) => number;
  branches: Branch[];
  /** The middle of the river from its source to its end, or nothing. */
  river: [x: number, z: number][];
  /** Where the start line is along the lap. */
  startS: number;
  /** The land before the river and the roads are cut through it. */
  land: (x: number, z: number, river: number) => number;
  /** How much mud, green and wet ground there is, each from 0 to 1. Mud slows vehicles down. */
  ground: (at: Spot) => [mud: number, green: number, wet: number];
  surface: (track: Track, x: number, z: number) => Surface;
  strips: Strip[];
  /** Places the scenery. */
  scatter: (kit: Scatter) => void;
  /** The shapes of the kinds of scenery that only this map has. */
  shapes?: Record<string, PropShape>;
  /** Stone stacks stand against every steep wall where this says yes. A map without it has none. */
  stacks?: (c: Cliff) => boolean;
}
