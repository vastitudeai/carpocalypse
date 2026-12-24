import { Track } from '../track';
import { canyon } from './canyon';
import { snowpark } from './snowpark';
import type { MapData } from './map';

/** Every map in the game, in the order in which people see them. The look of each one is in `src/render/looks`. */
export const MAPS = {
  canyon,
  snowpark,
} satisfies Record<string, MapData>;

export type MapId = keyof typeof MAPS;
export const MAP_IDS = Object.keys(MAPS) as MapId[];
export const isMap = (m: unknown): m is MapId => typeof m === 'string' && Object.hasOwn(MAPS, m);

const built = new Map<MapId, Track>();
/** The track of a map. It takes a while to build, so that happens once, the first time that somebody needs it. */
export function trackOf(id: MapId): Track {
  let track = built.get(id);
  if (!track) built.set(id, (track = new Track(MAPS[id])));
  return track;
}
