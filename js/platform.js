// @ts-check
// platform.js — ブラウザ(PWA)と、Android アプリの WebView に同梱したときの違いを吸収する
//
// アプリでは、ブラウザのダウンロード・共有・タイマーの振動がそのままでは使えないので、
// アプリ側が window.TorekanApp として用意した機能を呼ぶ。ブラウザには TorekanApp が無い。
//
//   画面 ── TorekanApp.saveFile(番号, ファイル名, 中身) ──> アプリ
//   画面 <── window.onTorekanAppResult(番号, 結果) ──────── アプリ
//
// サーキットの時計(circuitClock)もアプリ側にある。画面を消すと WebView の処理は止まるため。
//
//   画面 ── circuitStart / circuitPause / circuitClear ──> アプリ(時間を計る・振動・通知)
//   画面 <── window.onTorekanCircuit() ─────────────────── 「位置が変わった」
//   画面 ── circuitState() ──> 今の位置(画面はいつもこれに合わせる)

import { vibrate, setVibrationOn } from './util.js';
import { getSetting, putSetting } from './db.js';

/** @typedef {'saved'|'canceled'|'failed'|'shared'|'granted'|'denied'} AppResult */

const app = () => /** @type {any} */ (window).TorekanApp;

/** Android アプリの中で動いているか */
export const isApp = () => !!app();

let lastId = 0;
/** @type {Map<string, (result: AppResult) => void>} */
const waiting = new Map();

/** @type {any} */ (window).onTorekanAppResult = (id, result) => {
  const resolve = waiting.get(id);
  waiting.delete(id);
  if (resolve) resolve(result);
};

/**
 * @param {'saveFile'|'shareFile'|'circuitAllowNotification'} method
 * @param {...string} args
 * @returns {Promise<AppResult>}
 */
function request(method, ...args) {
  return new Promise((resolve) => {
    const id = String(++lastId);
    waiting.set(id, resolve);
    try {
      app()[method](id, ...args);
    } catch {
      waiting.delete(id);
      resolve('failed');
    }
  });
}

/** 保存先を選んで書き込む。'saved' は、アプリが書き込んだ中身を読み直して確かめたときだけ返る */
export const saveFileInApp = (fileName, text) => request('saveFile', fileName, text);

/** 共有画面を開く。'shared' は画面を開けたという意味で、渡した先で保存できたかは分からない */
export const shareFileInApp = (fileName, text) => request('shareFile', fileName, text);

/**
 * タイマーの区切りを知らせる振動(鳴らす,休む,鳴らす… のミリ秒)。
 * アプリの WebView では navigator.vibrate が「タッチ操作の振動」として扱われ、スマホで
 * その設定がオフだと鳴らない。タイマーはそれでは困るので、アプリ側にアラームとして鳴らしてもらう。
 * @param {number|number[]} pattern
 */
export function vibrateAlarm(pattern) {
  if (!isApp()) { vibrate(/** @type {any} */ (pattern)); return; }
  try { app().vibrateAlarm([pattern].flat().join(',')); } catch { /* 振動は失敗しても致命的でない */ }
}

/** 振動を使えるか(iPhone のブラウザには機能が無い) */
export const canVibrate = () => isApp() || 'vibrate' in navigator;

// アプリでは、画面が止まっている間の振動もアプリ側が鳴らすので、ON/OFF をアプリ側にも伝える
function applyVibration(on) {
  setVibrationOn(on);
  if (isApp()) app().setVibration(on);
}

/** 保存してある振動の ON/OFF を反映する(起動したとき、取り込んだあと) @returns {Promise<boolean>} */
export async function loadVibration() {
  const on = (await getSetting('vibration', true)) !== false;
  applyVibration(on);
  return on;
}

/** 振動の ON/OFF を切り替える。ON にしたときは、1回鳴らして知らせる */
export async function saveVibration(on) {
  applyVibration(on);
  if (on) vibrateAlarm(200);
  await putSetting('vibration', on);
}

/**
 * 記録の控えの置き場(アプリの中だけ)。いつ作り、どう戻すかは logic/backup.js が決める。
 * storeId は控えの持ち主(deviceId)。id は「storeId/日付」
 */
export const recordBackup = {
  /** 今日の控えを書き換える。書けたことを確かめたときだけ true @returns {boolean} */
  save: (storeId, text) => app().backupSave(storeId, text),
  /** @returns {{id: string, savedAt: number}[]} */
  list: () => JSON.parse(app().backupList()),
  /** @returns {string} 無ければ空文字 */
  read: (id) => app().backupRead(id),
  /** 作り直される前の控えを、今の控えとして引き継ぐ */
  adopt: (fromId, toId) => { app().backupAdopt(fromId, toId); },
  clear: () => { app().backupClear(); },
};

/**
 * サーキットの時計が今いる位置。
 * alive=false は、アプリごと終了させられて時計が止まっている(最後に保存した位置が残っている)という意味。
 * @typedef {{sessionId: string, segIndex: number, segEndAt: number, remainingMs: number,
 *   paused: boolean, finished: boolean, alive: boolean}} CircuitPosition
 */

/** @returns {CircuitPosition|null} */
const position = (json) => { try { return json ? JSON.parse(json) : null; } catch { return null; } };

/** @type {(() => void)|null} */
let circuitListener = null;

/** サーキットの時計(アプリの中だけで使う) */
export const circuitClock = {
  /** 通知を出してよいか確かめる。初回は許可を求める画面が出る */
  allowNotification: () => request('circuitAllowNotification'),
  /** 指定の位置から動かす。始められなければ null */
  start: (session) => position(app().circuitStart(JSON.stringify(session))),
  pause: () => position(app().circuitPause()),
  state: () => position(app().circuitState()),
  /** 記録を書き終えた、または途中でやめた */
  clear: () => { app().circuitClear(); },
  /** サーキットの画面が出ている間だけ、位置の変化を受け取る(null で解除) */
  listen: (fn) => { circuitListener = fn; },
  /** サーキットの画面を出すべきか: 時計が動いている、または完走したのに記録がまだ */
  needsScreen: () => {
    const p = position(app().circuitState());
    return !!p && (p.finished || (p.alive && !p.paused));
  },
};

// ほかの画面にいる間に通知の「再開」が押されたら、サーキットの画面に移る
/** @type {any} */ (window).onTorekanCircuit = () => {
  if (circuitListener) circuitListener();
  else if (circuitClock.needsScreen()) location.hash = '#/circuit';
};
