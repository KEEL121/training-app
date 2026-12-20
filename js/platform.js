// @ts-check
// platform.js — ブラウザ(PWA)と、Android アプリの WebView に同梱したときの違いを吸収する
//
// アプリでは、ブラウザのダウンロード・共有・タイマーの振動がそのままでは使えないので、
// アプリ側が window.TorekanApp として用意した機能を呼ぶ。ブラウザには TorekanApp が無い。
//
//   画面 ── TorekanApp.saveFile(番号, ファイル名, 中身) ──> アプリ
//   画面 <── window.onTorekanAppResult(番号, 結果) ──────── アプリ

import { vibrate } from './util.js';

/** @typedef {'saved'|'canceled'|'failed'|'shared'} AppResult */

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
 * @param {'saveFile'|'shareFile'} method
 * @returns {Promise<AppResult>}
 */
function request(method, fileName, text) {
  return new Promise((resolve) => {
    const id = String(++lastId);
    waiting.set(id, resolve);
    try {
      app()[method](id, fileName, text);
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
