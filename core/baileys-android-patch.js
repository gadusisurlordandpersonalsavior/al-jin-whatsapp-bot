// core/baileys-android-patch.js
// HYBRID IDENTITY - the combination proven by Qadeer's mini bot (forensic run: view-once media arrived
// directly, no stub, no retry needed), reproduced on stock @whiskeysockets/baileys 7.1.1:
//
//   PAIRING  (registration payload): Safari on a Mac
//        userAgent platform MACOS(24), device 'Mac', osVersion '14.4.1', osBuild '23E224', webInfo WEB_BROWSER,
//        browser tuple ['Mac OS','Safari','14.4.1']  -> Linked Devices shows "Safari"
//   EVERY LOGIN after that (login payload): Android
//        userAgent platform ANDROID(0), device 'Android', osVersion '0.1', osBuild '0.1', NO webInfo
//        (exactly what StableBail sends for Browsers.androidPhone('Chrome'))
//
// What did NOT work (measured): Android identity at pairing (stream error 516, logged out), and a Safari/Mac
// identity at login (view-once arrives only as an empty stub).
//
// Your existing session that was paired as "Safari" can be reused as is: just restart.
// If it was paired with any other identity, unlink it on the phone, delete the session and pair again.
//
// Namespace import: if a Baileys release moves/renames `proto`, this file degrades to a no-op
// instead of crashing the whole bot at startup with a missing-export SyntaxError.
import * as BaileysNS from '@whiskeysockets/baileys';
const proto = BaileysNS.proto || BaileysNS.default?.proto;
const dbg = (...a) => { if (process.env.WA_PATCH_DEBUG) console.error('[android-patch]', ...a); };

// Replace obj[key] with a wrapper; never throws (frozen / getter-only / missing -> skipped).
function wrap(obj, key, make) {
  try {
    const orig = obj?.[key];
    if (typeof orig !== 'function') return dbg(`${key} not found - skipped`);
    obj[key] = make(orig);
  } catch (e) { dbg(`${key} not patchable - skipped:`, e?.message); }
}

// ---- Configuration (all optional) ----
//   WA_UA_ANDROID=0   -> disable this patch completely (stock behaviour)
//   WA_LOGIN=safari   -> keep the Safari/Mac identity at login too (old behaviour, view-once becomes a stub)
//   WA_TUPLE=a,b,c    -> browser tuple used for pairing (default Mac OS,Safari,14.4.1)
//   WA_VERSION=2,3000,N -> force the WhatsApp Web version
const off = (v) => ['0', 'false', 'off'].includes(String(v).toLowerCase());
const ENABLED = !off(process.env.WA_UA_ANDROID ?? '1');
const LOGIN_AS_SAFARI = String(process.env.WA_LOGIN || '').toLowerCase() === 'safari';
const TUPLE = (process.env.WA_TUPLE || 'Mac OS,Safari,14.4.1').split(',').map((s) => s.trim());

const UAP = proto?.ClientPayload?.UserAgent?.Platform || {};
const PLATFORM = { ANDROID: UAP.ANDROID ?? 0, MACOS: UAP.MACOS ?? 24 };

// ---- userAgent rewrite: registration = Safari/Mac, login = Android ----
const logged = { registration: false, login: false };
wrap(proto?.ClientPayload, 'fromObject', (orig) => function patchedClientPayloadFromObject(object) {
  try {
    if (ENABLED && object) {
      const kind = (object.devicePairingData || object.regData) ? 'registration' : 'login';
      const ua = object.userAgent;
      const before = ua ? `platform=${ua.platform} device=${ua.device} os=${ua.osVersion}` : 'none';
      const asAndroid = kind === 'login' && !LOGIN_AS_SAFARI;
      if (ua) {
        if (asAndroid) {
          ua.platform = PLATFORM.ANDROID;
          ua.device = 'Android';
          ua.osVersion = '0.1';
          ua.osBuildNumber = '0.1';
        } else {
          ua.platform = PLATFORM.MACOS;
          ua.device = 'Mac';
          ua.osVersion = '14.4.1';
          ua.osBuildNumber = '23E224';
        }
      }
      if (asAndroid) {
        delete object.webInfo; // StableBail sends no webInfo for Android
      } else if (!object.webInfo && proto?.ClientPayload?.WebInfo?.WebSubPlatform) {
        object.webInfo = { webSubPlatform: proto.ClientPayload.WebInfo.WebSubPlatform.WEB_BROWSER };
      }
      if (!logged[kind]) {
        logged[kind] = true;
        console.log(`[android-ua] ${kind} payload: was {${before}} -> now {platform=${ua?.platform} device=${ua?.device} os=${ua?.osVersion} webInfo=${object.webInfo ? 'yes' : 'no'}}  (${asAndroid ? 'ANDROID login' : 'SAFARI/Mac'})`);
      }
    }
  } catch (e) { dbg('ClientPayload:', e?.message); }
  return orig.call(this, object);
});


// ---- view-once audit line (runs BEFORE your bot's own handlers, changes nothing) ----
// Same detection as the forensic run that succeeded: WhatsApp now sends view-once as a DIRECT media node with
// viewOnce:true (no wrapper), so both the wrapper keys and the leaf flag are checked.
//   WA_VV_AUDIT=all  -> log every incoming message, not only view-once ones
//   WA_VV_AUDIT=0    -> no audit lines
function detectViewOnce(message) {
  let curr = message || {};
  for (let i = 0; i < 8; i++) {
    if (curr.viewOnceMessage || curr.viewOnceMessageV2 || curr.viewOnceMessageV2Extension) return true;
    const next = curr.ephemeralMessage?.message || curr.deviceSentMessage?.message || curr.editedMessage?.message
      || curr.documentWithCaptionMessage?.message || curr.associatedChildMessage?.message;
    if (!next) break;
    curr = next;
  }
  const node = curr.imageMessage || curr.videoMessage || curr.ptvMessage || curr.audioMessage;
  return !!(node && node.viewOnce);
}
const AUDIT = String(process.env.WA_VV_AUDIT ?? '1').toLowerCase();
function attachViewOnceAudit(sock) {
  try {
    if (AUDIT === '0' || AUDIT === 'off' || !sock?.ev?.on) return;
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages || []) {
        try {
          const keys = Object.keys(m?.message || {});
          const detect = detectViewOnce(m?.message);
          const stub = !!(m?.key?.isViewOnce || (m?.messageStubParameters || []).some((x) => /view_once/i.test(String(x))));
          if (!(detect || stub || AUDIT === 'all')) continue;
          const leaf = m?.message?.imageMessage || m?.message?.videoMessage || m?.message?.ptvMessage || m?.message?.audioMessage;
          console.log(`[vv-audit] ${m?.key?.id} keys=${JSON.stringify(keys)} detect=${detect} stub=${stub}${leaf ? ` media{url=${!!leaf.url} directPath=${!!leaf.directPath} mediaKey=${!!leaf.mediaKey}}` : ''}`);
        } catch { /* audit must never break the bot */ }
      }
    });
  } catch (e) { dbg('audit:', e?.message); }
}

// ---- browser tuple, applied when the socket is CREATED (Baileys copies it once) ----
// Safari tuple -> DeviceProps SAFARI, pairing id 6, pairing display "Safari (Mac OS)".
export function applyAndroidCompanionPatch(makeWASocket) {
  return function patchedMakeWASocket(config) {
    let cfg = config;
    try {
      if (ENABLED && config && TUPLE.length >= 3) {
        cfg = { ...config, browser: TUPLE };
        const v = (process.env.WA_VERSION || '').split(',').map(Number);
        if (v.length === 3 && v.every(Number.isFinite)) cfg.version = v;
        console.log(`[android-ua] hybrid identity active: pairing tuple [${TUPLE.join(', ')}], login = ${LOGIN_AS_SAFARI ? 'Safari' : 'Android'}`);
      }
    } catch (e) { dbg('tuple:', e?.message); cfg = config; }
    const sock = makeWASocket(cfg);
    attachViewOnceAudit(sock); // registered first, so it logs before the bot's own handlers run
    return sock;
  };
}

export default applyAndroidCompanionPatch;
