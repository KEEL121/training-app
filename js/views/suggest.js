// @ts-check
// suggest.js — いつものメニューの詳細画面(#/suggest)。今日の目標と、その理由を出す

import { el, todayStr } from '../util.js';
import { getAll, getSetting } from '../db.js';
import { buildRoutine, describeTarget } from '../logic/suggestion.js';
import { DEFAULT_SUGGESTION } from '../seed.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../router.js';

export async function render(container) {
  const cutoff = (await getSetting('dateCutoff', { hour: 3 })).hour;
  const today = todayStr(cutoff);
  const [workouts, exercises, params] = await Promise.all([
    getAll('workouts'), getAll('exercises'), getSetting('suggestion', DEFAULT_SUGGESTION),
  ]);

  container.append(
    el('div', { class: 'view-header' },
      el('button', { class: 'back-btn', 'aria-label': '戻る', onClick: () => navigate('/') }, icon('chevronLeft')),
      el('h1', { text: 'いつものメニュー' }),
    ),
  );

  const { items, others } = buildRoutine(workouts, exercises, params, today);

  if (items.length === 0) {
    container.append(el('div', { class: 'empty-state' },
      el('div', { class: 'empty-emoji', text: '💪' }),
      el('p', { text: '筋トレを記録すると、よくやる種目と今日の目標がここに出ます。' }),
      el('button', { class: 'btn btn-primary', text: '種目を選ぶ', onClick: () => navigate('/workout') }),
    ));
    return;
  }

  container.append(el('p', {
    class: 'caption mb-4',
    text: '最近よくやっている種目に、間があいている部位を1つ足したものです。サーキットは数えていません。',
  }));
  for (const item of items) container.append(itemCard(item));

  if (others.length > 0) {
    container.append(el('div', { class: 'section-title mt-4 mb-2', text: 'そのほか、最近やっている種目' }));
    for (const item of others) container.append(itemCard(item));
  }

  container.append(el('p', { class: 'caption text-center mt-4', text: '目標は初期値です。記録画面で自由に変更できます。' }));
}

/** @param {import('../logic/suggestion.js').RoutineItem} item */
function itemCard(item) {
  return el('div', { class: 'card mb-2' },
    el('div', { class: 'row-between' },
      el('div', { class: 'li-title', text: item.exerciseName }),
      item.deload ? el('span', { class: 'pill warn', text: '重量を下げる' })
        : (item.extra ? el('span', { class: 'pill', text: `${item.groupLabel}は久しぶり` }) : null),
    ),
    el('div', { class: 'num mt-2', text: `目標 ${describeTarget(item.sets)}` }),
    el('p', { class: 'caption mt-2', text: (item.last ? `前回 ${item.last} → ` : '') + item.reason }),
    item.doneToday
      ? el('button', { class: 'btn btn-cta mt-2', text: '✓ 今日は記録済み(続きを開く)', onClick: () => navigate(`/workout/${item.exerciseId}`) })
      : el('button', { class: 'btn btn-primary btn-cta mt-2', text: '記録を始める', onClick: () => navigate(`/workout/${item.exerciseId}`) }),
  );
}
