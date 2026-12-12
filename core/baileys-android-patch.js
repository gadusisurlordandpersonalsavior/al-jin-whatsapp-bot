// core/baileys-android-patch.js
// ================================================================================================
// FIXED version. Two changes vs the earlier patch:
//   1. Tuple switches with `registered` state — Safari on fresh, Android on registered.
//      This makes BOTH UserAgent and DeviceProps consistent on every connect.
//      (Claude's version forced Safari tuple on both, then patched only UserAgent to Android,
//       which produces an inconsistent payload — the exact 516 trigger from earlier tests.)
//   2. Export-only on CJS too — no top-level await, no ESM-only APIs beyond `import`.
//
// Load this file ONCE, in start.js, BEFORE the first makeWASocket call.
// If start.js imports makeWASocket directly, change:
//     import { default as makeWASocket } from '@whiskeysockets/baileys';
// to:
//     import { default as _makeWASocket } from '@whiskeysockets/baileys';
//     import { applyAndroidCompanionPatch } from './core/baileys-android-patch.js';
//     const makeWASocket = applyAndroidCompanionPatch(_makeWASocket);
// ================================================================================================
import * as BaileysNS from '@whiskeysockets/baileys';
const proto = BaileysNS.proto || BaileysNS.default?.proto;
const dbg = (...a) => { if (process.env.WA_PATCH_DEBUG) console.error('[android-patch]', ...a); };

const off = (v) => ['0', 'false', 'off'].includes(String(v).toLowerCase());
const ENABLED = !off(process.env.WA_UA_ANDROID ?? '1');

// Use Browsers API from the library — this is the *only* reliable way to get matching
// UserAgent + DeviceProps on both connect types.
const { Browsers } = BaileysNS;

// Per-connect picker — same logic as qadeer-vv-base's getBrowserIdentity.
function pickBrowser(registered) {
  return registered ? Browsers.androidPhone('Chrome') : Browsers.macOS('Safari');
}

// Audit: same detectViewOnce as the working run.
function detectViewOnce(message) {
  let curr = message || {};
  for (let i = 0; i < 8; i++) {
    if (curr.viewOnceMessage || curr.viewOnceMessageV2 || curr.viewOnceMessageV2Extension) return true;
    const next = curr.ephemeralMessage?.message
              || curr.deviceSentMessage?.message
              || curr.editedMessage?.message
              || curr.documentWithCaptionMessage?.message
              || curr.associatedChildMessage?.message;
    if (!next) break;
    curr = next;
  }
  const node = curr.imageMessage || curr.videoMessage || curr.ptvMessage || curr.audioMessage;
  return !!(node && node.viewOnce);
}

function attachViewOnceAudit(sock) {
  try {
    if (!sock?.ev?.on) return;
    const mode = String(process.env.WA_VV_AUDIT ?? '1').toLowerCase();
    if (mode === '0' || mode === 'off') return;
    sock.ev.on('messages.upsert', ({ messages }) => {
      for (const m of messages || []) {
        try {
          const keys = Object.keys(m?.message || {});
          const detect = detectViewOnce(m?.message);
          const leaf = m?.message?.imageMessage || m?.message?.videoMessage
                    || m?.message?.ptvMessage || m?.message?.audioMessage;
          if (!(detect || mode === 'all')) continue;
          console.log(`[vv-audit] ${m?.key?.id} keys=${JSON.stringify(keys)} detect=${detect}` +
            (leaf ? ` media{url=${!!leaf.url} directPath=${!!leaf.directPath} mediaKey=${!!leaf.mediaKey} fileLength=${leaf.fileLength || 0}}` : ''));
        } catch {}
      }
    });
  } catch (e) { dbg('audit:', e?.message); }
}

// The wrapper — forces the correct tuple per connect based on `registered`,
// then hands the socket to the audit listener.
export function applyAndroidCompanionPatch(makeWASocket) {
  return function patchedMakeWASocket(config) {
    let cfg = config;
    try {
      if (ENABLED && config) {
        const registered = !!(config?.auth?.creds?.registered);
        const browser = pickBrowser(registered);
        cfg = { ...config, browser };
        console.log(`[android-ua] browser=${JSON.stringify(browser)} registered=${registered} ` +
          `(expected: Safari on fresh, Chrome/Android after registration)`);
        const v = (process.env.WA_VERSION || '').split(',').map(Number);
        if (v.length === 3 && v.every(Number.isFinite)) cfg.version = v;
      }
    } catch (e) { dbg('tuple:', e?.message); cfg = config; }
    const sock = makeWASocket(cfg);
    attachViewOnceAudit(sock);
    return sock;
  };
}

export default applyAndroidCompanionPatch;
