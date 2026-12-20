// @ts-check
// backup.js — 記録の控え(アプリの中だけ)
//
// WebView は保存データが壊れていると判断すると、消して作り直すことがある。
// 記録が変わるたびに、WebView の外(アプリ専用のフォルダ)にも同じ中身を置いておく。
//
//   記録 ──> IndexedDB ──(書き込みの2秒後・画面を離れるとき)──> 控え(1日1つ、7日分)
//   記録が空で始まった <──(戻すか尋ねる)── 控え
//
// 控えは deviceId ごとに分かれている。deviceId は IndexedDB が作り直されると変わるので、
// 空になったあとの控えが、前の良い控えを上書きすることはない。

import { getAll, getSetting, onWrite } from '../db.js';
import { buildExport, parseImport, planMerge, applyMerge } from './sync.js';
import { recordBackup } from '../platform.js';

const WAIT_MS = 2000;
const RECORD_STORES = ['workouts', 'cardio', 'body'];
// 運動中の途中経過。区間が変わるたびに書かれるが、控えに要るのは記録のほう
const IN_PROGRESS_KEYS = ['activeCircuitTimer', 'activeWorkout'];

/** @typedef {{storeId: string, savedAt: number, count: number, skipped: number, lost: boolean,
 *   data: Object<string, any[]>}} Copy  lost=今の保存場所に作り直される前の控え */

let timer = 0;
/** 直前の控えが終わるまで待って、順番に書く @type {Promise<boolean>} */
let last = Promise.resolve(true);
let failed = false;

/** 記録が変わるたびに控えを作り始める。onFail は書けなかったときに1回だけ呼ぶ */
export function startAutoBackup(onFail) {
  const flush = () => saveCopy().then((ok) => {
    if (!ok && !failed) onFail();
    failed = !ok;
  });
  onWrite((store, key) => {
    if (store === 'settings' && IN_PROGRESS_KEYS.includes(key)) return;
    clearTimeout(timer);
    timer = window.setTimeout(flush, WAIT_MS);
  });
  // 隠れた画面の処理はやがて止まるので、離れるときは待たずに書く
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && timer) flush();
  });
  flush();
}

/** 今の記録を控えに書く。書けたか、書くものが無ければ true */
function saveCopy() {
  clearTimeout(timer);
  timer = 0;
  last = last.then(async () => {
    const { data, ...head } = await buildExport();
    if (RECORD_STORES.every((s) => data[s].length === 0)) return true; // 空の控えは作らない
    return recordBackup.save(await getSetting('deviceId'), JSON.stringify({ ...head, data }));
  }).catch(() => false);
  return last;
}

/** 控えの状態(設定画面の表示用) */
export async function backupStatus() {
  const own = await getSetting('deviceId');
  const times = recordBackup.list().filter((c) => c.id.startsWith(own + '/')).map((c) => c.savedAt);
  return { savedAt: times.length ? Math.max(...times) : null, failed };
}

/** 戻せる控え。中身まで読めて、記録が入っているものだけを新しい順に @returns {Promise<Copy[]>} */
export async function listCopies() {
  const own = await getSetting('deviceId');
  const copies = [];
  for (const { id, savedAt } of recordBackup.list()) {
    const parsed = parseImport(recordBackup.read(id));
    if (!parsed.ok) continue;
    const count = RECORD_STORES.reduce((n, s) => n + parsed.data[s].filter((r) => !r.deletedAt).length, 0);
    const storeId = id.split('/')[0];
    if (count > 0) copies.push({ storeId, savedAt, count, skipped: parsed.skipped, lost: storeId !== own, data: parsed.data });
  }
  return copies.sort((a, b) => b.savedAt - a.savedAt);
}

/** 記録が1件も無いのに控えが残っていれば、記録が一番多い控え(同じなら新しいほう) */
export async function copyForEmptyRecords() {
  for (const store of RECORD_STORES) {
    // 自分で消した記録(削除の印)が残っていれば、保存場所が作り直されたわけではない
    if ((await getAll(store, { includeDeleted: true })).length > 0) return null;
  }
  return (await listCopies()).reduce((best, c) => (!best || c.count > best.count ? c : best), /** @type {Copy|null} */ (null));
}

/**
 * 戻す計画。今ある記録は消さず、控えにだけある記録を足す(両方にあれば新しいほう)。
 * 作り直されたあとの種目と設定は初期値なので、そのときだけは控えを優先する。
 * @param {Copy} copy
 */
export const planRestore = (copy) => planMerge(copy.data, null, copy.lost ? ['exercises', 'settings'] : []);

/** @param {Copy} copy */
export async function restoreCopy(copy, plan) {
  await applyMerge(plan);
  // 戻した中身が今の控えに入ったことを確かめてから、前の控えを引き継ぐ
  if (copy.lost && await saveCopy()) recordBackup.adopt(copy.storeId, await getSetting('deviceId'));
}
