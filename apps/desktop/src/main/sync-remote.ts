import { hostname } from 'node:os';
import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import { OfflineError, type SyncRemote } from './sync';

/** SyncEngine이 쓰는 Supabase 연결 */
export function supabaseRemote(client: SupabaseClient, userId: string): SyncRemote {
  const rpc = async <T>(name: string, args: object): Promise<T> => {
    const { data, error, status } = await client.rpc(name, args);
    if (error) throw status === 0 ? new OfflineError(error.message) : new Error(`${name}: ${error.message}`);
    return data as T;
  };
  return {
    push: (device, changes) => rpc('push_changes', { device, changes }),
    pull: (since_rev) => rpc('pull_changes', { since_rev }),
    subscribe(device, onSignal) {
      let channel: RealtimeChannel | undefined;
      let closed = false;
      void (async () => {
        await client.from('devices').upsert({ id: device, name: hostname(), platform: process.platform, last_seen: new Date().toISOString() });
        await client.realtime.setAuth();
        if (closed) return;
        channel = client
          .channel(`sync:${userId}`, { config: { private: true } })
          .on('broadcast', { event: 'changed' }, ({ payload }: { payload?: { device_id?: string } }) => {
            if (payload?.device_id !== device) onSignal();
          })
          // 다시 연결될 때도 불려서, 끊긴 동안의 변경을 받는다
          .subscribe((status, err) => {
            if (status === 'SUBSCRIBED') onSignal();
            else if (err) console.warn('[sync] realtime', status, err.message);
          });
      })().catch((e: unknown) => console.warn('[sync] realtime', e));
      return () => {
        closed = true;
        if (channel) void client.removeChannel(channel);
      };
    },
  };
}
