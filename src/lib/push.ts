import { supabase } from './supabase';

/**
 * Real push notifications: they reach the phone with the app closed (order updates, booking reminders).
 * The phone gets a push address from its browser and we save it against the person (migration 0042);
 * the push-notify Edge Function sends to it. This key is the public half of the pair; the private half is a
 * Supabase secret and never in the app.
 */
const VAPID_PUBLIC_KEY = 'BMmfUp5esiP_XyNT0dl6JJK0wDA_rL6fOKJ-NvfPqJAsUhlKeE3XK5CpHM7yRLZRiu3YQu254VPes3l84Sp-eNA';

export function isPushSupported(): boolean {
  return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}

/** iPhone only allows push from the app added to the Home Screen, not from a Safari tab. */
export function needsHomeScreenFirst(): boolean {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const installed = (navigator as { standalone?: boolean }).standalone === true;
  return ios && !installed && !('PushManager' in window);
}

function keyBytes(base64url: string): Uint8Array {
  const b64 = (base64url + '='.repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

/** Get (or reuse) this phone's push address and save it for this person. Needs notification permission already. */
export async function subscribePush(userId: string): Promise<boolean> {
  if (!isPushSupported() || Notification.permission !== 'granted') return false;
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
  const j = sub.toJSON() as { endpoint?: string; keys?: { p256dh?: string; auth?: string } };
  if (!j.endpoint || !j.keys?.p256dh || !j.keys.auth) return false;
  const { error } = await supabase.rpc('save_push_subscription', {
    p_user: userId, p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth,
  });
  if (error) throw new Error(error.message);
  return true;
}

/** Stop pushes to this phone. */
export async function unsubscribePush(): Promise<void> {
  if (!isPushSupported()) return;
  const reg = await navigator.serviceWorker.getRegistration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await supabase.rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
  await sub.unsubscribe();
}
