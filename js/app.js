// @ts-check
// app.js — エントリポイント(DB初期化 → シード → ルータ起動 → SW登録)

import { defineRoutes, handleRoute, navigate } from './router.js';
import { openDB, getSetting } from './db.js';
import { seedIfNeeded } from './seed.js';
import { isApp, circuitClock, loadVibration } from './platform.js';
import { startAutoBackup, copyForEmptyRecords, planRestore, restoreCopy } from './logic/backup.js';
import { formatDateTimeJa } from './util.js';
import { hydrateStaticIcons } from './ui/icons.js';
import { openSheet, confirmDialog, toast } from './ui/components.js';

import * as home from './views/home.js';
import * as workout from './views/workout.js';
import * as cardio from './views/cardio.js';
import * as body from './views/body.js';
import * as history from './views/history.js';
import * as charts from './views/charts.js';
import * as suggestView from './views/suggest.js';
import * as exercises from './views/exercises.js';
import * as settings from './views/settings.js';
import * as onboarding from './views/onboarding.js';
import * as circuit from './views/circuit.js';

async function main() {
  hydrateStaticIcons();
  await openDB();
  await seedIfNeeded();

  const view = document.getElementById('view');
  defineRoutes([
    { pattern: '/', render: home.render, nav: 'home' },
    { pattern: '/workout', render: workout.renderPicker, fullscreen: true },
    { pattern: '/workout/:exerciseId', render: workout.renderSession, fullscreen: true },
    { pattern: '/workout-rec/:recordId', render: workout.renderSession, fullscreen: true },
    { pattern: '/circuit', render: circuit.render, fullscreen: true },
    { pattern: '/cardio', render: cardio.render, fullscreen: true },
    { pattern: '/cardio/:id', render: cardio.render, fullscreen: true },
    { pattern: '/body', render: body.render, fullscreen: true },
    { pattern: '/body/:date', render: body.render, fullscreen: true },
    { pattern: '/history', render: history.render, nav: 'history' },
    { pattern: '/charts', render: charts.render, nav: 'charts' },
    { pattern: '/suggest', render: suggestView.render, nav: 'home' },
    { pattern: '/exercises', render: exercises.render, nav: 'settings' },
    { pattern: '/settings', render: settings.render, nav: 'settings' },
    { pattern: '/onboarding', render: onboarding.render, fullscreen: true },
  ], view);

  // FAB: 記録メニュー
  const fab = document.getElementById('fab');
  fab.hidden = false;
  fab.addEventListener('click', () => {
    openSheet('記録する', [
      { label: '筋トレ', sub: '種目×重量×回数×セット', iconName: 'dumbbell', onSelect: () => navigate('/workout') },
      { label: '有酸素運動', sub: '時間・距離', iconName: 'run', onSelect: () => navigate('/cardio') },
      { label: '体組成', sub: '体重・体脂肪率', iconName: 'scale', onSelect: () => navigate('/body') },
    ]);
  });

  if (isApp()) {
    await offerRestore();
    startAutoBackup(() => toast('記録の控えを作れませんでした。スマホの空き容量を確認してください', { duration: 8000 }));
  }

  await loadVibration();

  // 初回はオンボーディングへ
  const onboarded = await getSetting('onboarded');
  if (!onboarded && (location.hash === '' || location.hash === '#/')) {
    location.hash = '#/onboarding';
  }

  // アプリ: 画面を作り直す前からサーキットが動いていれば、その画面から始める
  if (isApp() && circuitClock.needsScreen()) window.history.replaceState(null, '', '#/circuit');

  await handleRoute();
  registerSW();
}

/** アプリ: 記録が空なのに控えが残っていれば、戻すか尋ねる(「あとで」なら、記録が空の間は次に開いたときも尋ねる) */
async function offerRestore() {
  const copy = await copyForEmptyRecords();
  if (!copy) return;
  const ok = await confirmDialog('記録が空になっています',
    `アプリの控え(${formatDateTimeJa(copy.savedAt)} 時点・記録 ${copy.count}件)が残っています。控えから戻しますか？ あとから設定画面で戻すこともできます。`,
    { okLabel: '控えから戻す', cancelLabel: 'あとで' });
  if (!ok) return;
  try {
    await restoreCopy(copy, await planRestore(copy));
    toast(`控えから記録 ${copy.count}件を戻しました`);
  } catch {
    toast('控えから戻せませんでした。設定画面からもう一度お試しください');
  }
}

/* ---- Service Worker登録+更新トースト ---- */
function registerSW() {
  if (isApp()) return; // アプリではファイルが同梱されているので、オフライン用の仕組みは要らない
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.register('./sw.js').then((reg) => {
    // 更新検出 → トーストで案内
    function promptUpdate(worker) {
      toast('新しいバージョンがあります', {
        actionLabel: '更新',
        duration: 10000,
        onAction: () => worker.postMessage({ type: 'SKIP_WAITING' }),
      });
    }
    if (reg.waiting && navigator.serviceWorker.controller) promptUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const worker = reg.installing;
      if (!worker) return;
      worker.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) {
          promptUpdate(worker);
        }
      });
    });
    // controllerchangeでのリロードは1回ガード(多重リロードループ防止)
    let reloaded = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloaded) return;
      reloaded = true;
      location.reload();
    });
  }).catch(() => { /* SW登録失敗はアプリ動作に影響しない */ });
}

main();
