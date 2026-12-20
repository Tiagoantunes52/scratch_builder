/**
 * Every game event and its payload. Add new events here; the EventBus is typed
 * against this map, so emitters and listeners stay in sync at compile time.
 */
export interface GameEvents {
  'time:hour': { day: number; hour: number };
  'time:newDay': { day: number };

  'inventory:changed': Record<string, never>;
  'item:gained': { item: string; count: number };
  'item:crafted': { recipe: string; item: string; count: number };
  'item:consumed': { item: string };

  'node:action': { node: string; action: string; nodeId: number };
  'building:placed': { buildable: string; uid: number };
  'building:removed': { buildable: string; uid: number };
  /** The rain put a fire out. */
  'building:fireOut': { uid: number };
  'building:action': { buildable: string; action: string; uid: number };

  'progression:milestone': { id: string; title: string };

  'player:collapsed': Record<string, never>;
  'player:slept': { day: number };
  'player:respawnSet': { x: number; z: number };

  'weather:thunder': { distance: number };

  'ui:toast': { text: string; kind?: 'info' | 'good' | 'warn' };
  'ui:panel': { panel: string | null };

  'game:saved': { at: number };
}
