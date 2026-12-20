// @ts-check
// home.js — ホーム/ダッシュボード
// 進行中セッション再開・通った回数・いつものメニュー・体重ミニ表示・今日の記録・バックアップ催促

import { el, todayStr, formatDateJa, fmtNum, daysBetween } from '../util.js';
import { get, getAll, getSetting } from '../db.js';
import { volume, isCircuitRecord, maxLevel } from '../logic/stats.js';
import { workoutKcal, cardioKcal, resolveWeight } from '../logic/calories.js';
import { buildRoutine, describeTarget } from '../logic/suggestion.js';
import { DEFAULT_SUGGESTION } from '../seed.js';
import { formatTotal, normalizeOrder, normalizeTiming } from '../data/circuits.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../router.js';

const BACKUP_PROMPT_DAYS = 30;

export async function render(container) {
  const cutoff = (await getSetting('dateCutoff', { hour: 3 })).hour;
  const today = todayStr(cutoff);

  const [workouts, cardio, bodies, exercises, profile, params] = await Promise.all([
    getAll('workouts'), getAll('cardio'), getAll('body'), getAll('exercises'),
    getSetting('profile'), getSetting('suggestion', DEFAULT_SUGGESTION),
  ]);
  const exById = Object.fromEntries(exercises.map((e) => [e.id, e]));

  container.append(
    el('div', { class: 'view-header' },
      el('h1', { text: formatDateJa(today) }),
    ),
  );

  /* ---- 進行中セッションの再開バナー(サーキット優先・二重表示しない) ---- */
  const circuitState = await getSetting('activeCircuitTimer');
  if (circuitState && circuitState.date === today) {
    const doneM = Math.floor((circuitState.segIndex || 0) / 4);
    const totalM = (circuitState.order || []).length || 10;
    container.append(el('div', { class: 'banner' },
      el('span', { class: 'grow', text: `🔄 サーキット ${doneM}/${totalM} 実施中` }),
      el('button', { class: 'btn btn-primary', text: '再開', onClick: () => navigate('/circuit') }),
    ));
  } else {
    const active = await getSetting('activeWorkout');
    if (active && active.date === today) {
      const ex = exById[active.exerciseId];
      const rec = await get('workouts', active.recordId);
      if (ex && rec && !rec.deletedAt) {
        const doneCount = (rec.sets || []).filter((s) => s.done).length;
        container.append(el('div', { class: 'banner' },
          el('span', { class: 'grow', text: `「${ex.name}」${doneCount}セットまで記録中` }),
          el('button', { class: 'btn btn-primary', text: '再開', onClick: () => navigate(`/workout/${ex.id}`) }),
        ));
      }
    }
  }

  /* ---- バックアップ催促バナー(30日超+記録あり) ---- */
  const lastExportAt = await getSetting('lastExportAt');
  const hasRecords = workouts.length + cardio.length + bodies.length > 0;
  if (hasRecords) {
    const daysSince = lastExportAt
      ? Math.floor((Date.now() - new Date(lastExportAt).getTime()) / 86400000)
      : Infinity;
    if (daysSince >= BACKUP_PROMPT_DAYS) {
      container.append(el('div', { class: 'banner banner-warn' },
        el('span', { class: 'grow', text: lastExportAt
          ? `最後のバックアップから${daysSince}日経過しています`
          : 'データのバックアップがまだありません' }),
        el('button', { class: 'btn', text: 'バックアップ', onClick: () => navigate('/settings') }),
      ));
    }
  }

  const grid = el('div', { class: 'home-grid' });
  container.append(grid);

  /* ---- 通った回数 + 今日のカロリー ---- */
  // 週ごとの比較は、休んだ週があると「先週比 -100%」のような数字になって役に立たないため使わない
  const trainedDays = [...new Set([...workouts, ...cardio].map((r) => r.date))].sort();
  const monthCount = trainedDays.filter((d) => d.slice(0, 7) === today.slice(0, 7)).length;
  const lastDay = trainedDays.filter((d) => d < today).pop();
  const trainedToday = trainedDays.includes(today);
  const visitNote = lastDay
    ? `前回(${formatDateJa(lastDay)})から${daysBetween(today, lastDay)}日${trainedToday ? 'ぶり' : ''}`
    : (trainedToday ? '今日が最初の記録です' : 'まだ記録がありません');

  let todayKcal = 0;
  const weightToday = resolveWeight(today, bodies, profile);
  if (weightToday) {
    for (const w of workouts.filter((x) => x.date === today)) {
      const ex = exById[w.exerciseId];
      if (ex) todayKcal += workoutKcal(w, ex, weightToday).kcal;
    }
    for (const c of cardio.filter((x) => x.date === today)) {
      const ex = exById[c.exerciseId];
      if (ex) todayKcal += cardioKcal(c, ex, weightToday);
    }
  }

  const latestBody = bodies.filter((b) => b.weightKg > 0).sort((a, b) => b.date.localeCompare(a.date))[0];

  grid.append(
    el('div', { class: 'card' },
      el('div', { class: 'section-title', text: '今月のトレーニング' }),
      el('div', { class: 'hero-num', text: `${monthCount} 回` }),
      el('div', { class: 'caption', text: visitNote }),
    ),
    el('div', { class: 'card' },
      el('div', { class: 'section-title', text: '今日の消費カロリー' }),
      el('div', { class: 'hero-num', text: fmtNum(todayKcal) + ' kcal' }),
      el('div', { class: 'caption', text: weightToday ? 'METs方式の推定値' : '体重を記録すると計算できます' }),
    ),
  );

  /* ---- 体重カード ---- */
  grid.append(el('div', {
    class: 'card tappable',
    role: 'button', tabindex: '0',
    onClick: () => navigate('/charts'),
  },
    el('div', { class: 'section-title', text: '体重' }),
    latestBody
      ? el('div', {},
          el('div', { class: 'hero-num', text: `${latestBody.weightKg} kg` }),
          el('div', { class: 'caption', text: `${formatDateJa(latestBody.date)} 記録${latestBody.bodyFatPct != null ? ` / 体脂肪 ${latestBody.bodyFatPct}%` : ''}` }),
        )
      : el('div', { class: 'caption', text: '未記録 — タップでグラフ、下のボタンで記録' }),
  ));

  /* ---- いつものメニュー ---- */
  const routine = buildRoutine(workouts, exercises, params, today);
  const routineCard = el('div', { class: 'card span-2' },
    el('div', { class: 'row-between' },
      el('div', { class: 'section-title', text: 'いつものメニュー' }),
      el('button', { class: 'btn btn-ghost', text: '詳しく', onClick: () => navigate('/suggest') }),
    ),
  );
  for (const item of routine.items) {
    const open = () => navigate(`/workout/${item.exerciseId}`); // 目標は記録画面が同じ計算で入れる
    routineCard.append(el('div', {
      class: 'list-item',
      role: 'button', tabindex: '0',
      onClick: open,
      onKeydown: (e) => { if (e.key === 'Enter') open(); },
    },
      el('div', { class: 'li-main' },
        el('div', { class: 'li-title', text: item.exerciseName }),
        el('div', { class: 'li-sub', text: item.doneToday ? '今日は記録済み' : `目標 ${describeTarget(item.sets)}` }),
      ),
      item.extra && !item.doneToday ? el('span', { class: 'pill', text: '久しぶり' }) : null,
      item.deload && !item.doneToday ? el('span', { class: 'pill warn', text: '重量を下げる' }) : null,
      item.doneToday ? el('span', { class: 'pill accent', text: '✓ 済み' }) : icon('chevronRight', 18),
    ));
  }
  if (routine.items.length === 0) {
    routineCard.append(el('p', { class: 'caption', text: '筋トレを記録すると、よくやる種目と今日の目標がここに出ます。' }));
  }
  grid.append(routineCard);

  /* ---- クイック記録ボタン ---- */
  // 所要時間は設定(台数×秒数)から算出 — 設定を変えたらラベルも追従する
  const circuitTotal = formatTotal(
    normalizeOrder(await getSetting('circuitOrder'), null),
    normalizeTiming(await getSetting('circuitTiming')),
  );
  grid.append(el('div', { class: 'card span-2' },
    el('div', { class: 'section-title', text: '記録する' }),
    el('div', { class: 'row' },
      el('button', { class: 'btn grow', onClick: () => navigate('/workout') }, icon('dumbbell', 18), '筋トレ'),
      el('button', { class: 'btn grow', onClick: () => navigate('/cardio') }, icon('run', 18), '有酸素'),
      el('button', { class: 'btn grow', onClick: () => navigate('/body') }, icon('scale', 18), '体組成'),
    ),
    el('button', { class: 'btn btn-cta mt-2', onClick: () => navigate('/circuit') },
      icon('timer', 18), `サーキット(${circuitTotal})`),
  ));

  /* ---- 今日の記録サマリ ---- */
  const todayWorkouts = workouts.filter((w) => w.date === today);
  const todayCardio = cardio.filter((c) => c.date === today);
  if (todayWorkouts.length + todayCardio.length > 0) {
    const summary = el('div', { class: 'card span-2' },
      el('div', { class: 'section-title', text: '今日の記録' }),
    );
    for (const w of todayWorkouts) {
      const ex = exById[w.exerciseId];
      const sets = (w.sets || []).filter((s) => s.done !== false);
      // サーキット記録は重量/回数を持たないので volume は 0。履歴と同じ見せ方に揃える
      const detail = isCircuitRecord(w)
        ? (maxLevel(w) > 0 ? `レベル ${maxLevel(w)}` : 'サーキット')
        : `${sets.length}セット ${fmtNum(volume(w))}kg`;
      summary.append(el('div', { class: 'row-between mt-2' },
        el('span', { text: ex ? ex.name : '?' }),
        el('span', { class: 'text-sub num', text: detail }),
      ));
    }
    for (const c of todayCardio) {
      const ex = exById[c.exerciseId];
      summary.append(el('div', { class: 'row-between mt-2' },
        el('span', { text: ex ? ex.name : '?' }),
        el('span', { class: 'text-sub num', text: `${c.durationMin}分${c.distanceKm ? ` ${c.distanceKm}km` : ''}` }),
      ));
    }
    grid.append(summary);
  }
}
