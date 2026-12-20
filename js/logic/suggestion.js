// @ts-check
// suggestion.js — ルールベースの提案エンジン(純ロジック・UI非依存)
//
//   buildRoutine        いつものメニュー = よくやる種目 + 間があいている部位の1種目
//   suggestForExercise  種目ごとの今日の目標(漸進性過負荷+デロード判定)
//     記録なし            --> 軽めで10回×3(重量空欄)
//     重量を使わない種目   --> 各セット+1回
//     全セット目標達成     --> 重量+increment、目標回数リセット
//       (一部のセットだけ重い場合は、先に全セットをその重量にそろえる)
//     目標未達あり        --> 同じ重量で各セット+1回
//     伸びが止まった       --> 約10%デロード(条件は isStalled を参照)
//   suggestLevel        サーキットの次のレベル(「楽」が続いたら1段上げる)

import { MUSCLE_LABEL } from '../data/default-exercises.js';
import { LEVEL_MAX } from '../data/circuits.js';
import { daysBetween } from '../util.js';
import { isCircuitRecord, isCurrentBasis, maxLevel } from './stats.js';

/** いつものメニューの判定に使う、直近の通常トレの日数 */
const ROUTINE_DAYS = 8;
/** よくやる種目から選ぶ数 */
const ROUTINE_MAIN = 3;
/** サーキットのレベルを上げるまでの「楽」の連続回数 */
const EASY_STREAK = 2;

/**
 * 提案の材料にしてよいセットか。
 * サーキット由来の記録は reps:null で保存されるため、これを弾かないと
 * 「目標1回〜」や誤ったデロード提案が出る(回数0扱いで常に未達判定になるため)。
 * @param {{done?: boolean, reps?: number|null}} s
 */
const isCountedSet = (s) => s.done !== false && (s.reps || 0) > 0;

const countedSets = (w) => (w.sets || []).filter(isCountedSet);
const topWeightOf = (sets) => Math.max(...sets.map((s) => s.weight || 0));

/**
 * @typedef {Object} SuggestionItem
 * @property {string} exerciseId
 * @property {string} exerciseName
 * @property {{weight: number|null, reps: number}[]} sets
 * @property {string|null} last 前回の内容(例 "40kg×10/10/8")。今の数え方の記録が無ければ null
 * @property {string} reason
 * @property {boolean} [deload]
 */

/**
 * @typedef {SuggestionItem & {groupLabel: string, extra: boolean, doneToday: boolean}} RoutineItem
 *   extra = 間があいている部位から足した1種目
 */

/**
 * いつものメニューを作る。
 * 昨日までの通常トレの記録だけで決めるので、今日の途中で顔ぶれが変わらない。
 *
 * 部位を日替わりで選ぶ方式はやめた。通う間隔が空くと同じ部位が何週間も回ってこず、
 * 「記録ゼロの部位を最優先」の規則でやったことのない種目ばかり並んでしまうため。
 *
 * @param {any[]} workouts 全筋トレ記録(deletedAt除外済み)
 * @param {any[]} exercises 種目マスタ(deletedAt除外済み)
 * @param {{targetRepsHigh: number, targetRepsLow: number, recoveryHours: number}} params
 * @param {string} today YYYY-MM-DD
 * @returns {{items: RoutineItem[], others: RoutineItem[]}}
 *   items = 今日のメニュー(実施順) / others = そのほか、直近で2日以上やった種目
 */
export function buildRoutine(workouts, exercises, params, today) {
  const exById = Object.fromEntries(
    exercises.filter((e) => e.type === 'strength').map((e) => [e.id, e]),
  );
  const normal = workouts.filter((w) =>
    exById[w.exerciseId] && !isCircuitRecord(w) && countedSets(w).length > 0);
  const past = normal.filter((w) => w.date < today);
  if (past.length === 0) return { items: [], others: [] };
  const doneToday = new Set(normal.filter((w) => w.date === today).map((w) => w.exerciseId));

  // 種目ごと・部位ごとの最終日と、通算の回数
  const lastByEx = {}, lastByGroup = {}, totalByEx = {};
  for (const w of past) {
    const g = exById[w.exerciseId].muscleGroup;
    if (!lastByEx[w.exerciseId] || w.date > lastByEx[w.exerciseId]) lastByEx[w.exerciseId] = w.date;
    if (g && (!lastByGroup[g] || w.date > lastByGroup[g])) lastByGroup[g] = w.date;
    totalByEx[w.exerciseId] = (totalByEx[w.exerciseId] || 0) + 1;
  }

  // 直近の通常トレ日から、種目ごとの実施日数と、その日の何番目にやるか(0=最初〜1=最後)を数える
  const days = [...new Set(past.map((w) => w.date))].sort().slice(-ROUTINE_DAYS);
  const recent = {};
  for (const d of days) {
    const ids = [...new Set(past
      .filter((w) => w.date === d)
      .sort((a, b) => (a.createdAt || '').localeCompare(b.createdAt || ''))
      .map((w) => w.exerciseId))];
    ids.forEach((id, i) => {
      const r = recent[id] || (recent[id] = { count: 0, pos: 0 });
      r.count++;
      r.pos += i / Math.max(ids.length - 1, 1);
    });
  }
  const position = (id) => (recent[id] ? recent[id].pos / recent[id].count : 0.5);

  // 回復期間内の部位は外す(全部外れるなら、外さずに出す)
  const recoveryDays = Math.ceil((params.recoveryHours ?? 48) / 24);
  const isResting = (g) => !!lastByGroup[g] && daysBetween(today, lastByGroup[g]) < recoveryDays;
  const ranked = Object.keys(recent).sort((a, b) =>
    recent[b].count - recent[a].count || lastByEx[b].localeCompare(lastByEx[a]));
  const rested = ranked.filter((id) => !isResting(exById[id].muscleGroup));
  const main = (rested.length > 0 ? rested : ranked).slice(0, ROUTINE_MAIN);

  // よくやる種目に入っていない部位のうち、いちばん間があいている部位から1種目
  const covered = new Set(main.map((id) => exById[id].muscleGroup));
  const extraGroup = Object.keys(lastByGroup)
    .filter((g) => !covered.has(g) && !isResting(g))
    .sort((a, b) => lastByGroup[a].localeCompare(lastByGroup[b]))[0];
  const extraId = extraGroup && Object.keys(lastByEx)
    .filter((id) => exById[id].muscleGroup === extraGroup)
    .sort((a, b) => lastByEx[b].localeCompare(lastByEx[a]) || totalByEx[b] - totalByEx[a])[0];

  const toItem = (id) => ({
    ...suggestForExercise(exById[id], past, params),
    groupLabel: MUSCLE_LABEL[exById[id].muscleGroup] || '',
    extra: id === extraId,
    doneToday: doneToday.has(id),
  });
  const menu = extraId ? [...main, extraId] : main;
  return {
    items: menu.slice().sort((a, b) => position(a) - position(b)).map(toItem),
    others: ranked.filter((id) => !menu.includes(id) && recent[id].count >= 2).map(toItem),
  };
}

/**
 * 1種目の今日の目標(漸進性過負荷+デロード判定)
 * @param {any} exercise
 * @param {any[]} allWorkouts 今日より前の記録を渡す(種目の絞り込みはここで行う)
 * @param {{targetRepsHigh: number, targetRepsLow: number}} params
 * @returns {SuggestionItem}
 */
export function suggestForExercise(exercise, allWorkouts, params) {
  const high = params.targetRepsHigh || 10;
  const low = params.targetRepsLow || 8;
  const inc = exercise.increment || 2.5;
  const result = (sets, reason, extra = {}) => ({
    exerciseId: exercise.id, exerciseName: exercise.name, last: null, sets, reason, ...extra,
  });
  const repeat = (n, weight, reps) => Array.from({ length: n }, () => ({ weight, reps }));

  // この種目の履歴(新しい順)。回数が記録されたセットを1つも含まない記録は使わない
  const all = allWorkouts.filter((w) => w.exerciseId === exercise.id && countedSets(w).length > 0);
  const history = all
    .filter((w) => isCurrentBasis(exercise, w))
    .sort((a, b) => b.date.localeCompare(a.date));

  if (history.length === 0) {
    return result(repeat(3, null, high), all.length > 0
      ? `重さの数え方を変えてから最初の記録。今の数え方で重量を入れてください(${high}回×3セット)`
      : `初めての種目。軽めの重量でフォーム確認から(${high}回×3セット)`);
  }

  const lastSets = countedSets(history[0]);
  const setCount = Math.min(Math.max(lastSets.length, 2), 5);
  const last = describeSets(lastSets);

  // 重量を入れていない種目(腕立て・腹筋など)は回数だけを伸ばす
  if (lastSets.every((s) => s.weight == null)) {
    return result(lastSets.slice(0, setCount).map((s) => ({ weight: null, reps: s.reps + 1 })),
      '前回より1回ずつ増やす', { last });
  }

  const topWeight = topWeightOf(lastSets);
  if (lastSets.every((s) => s.reps >= high)) {
    if (lastSets.some((s) => (s.weight || 0) < topWeight)) {
      return result(repeat(setCount, topWeight, high),
        `全セットを${topWeight}kgにそろえる`, { last });
    }
    const newWeight = nextWeight(topWeight, inc);
    return result(repeat(setCount, newWeight, low),
      `全セット${high}回を達成 → ${newWeight}kgに上げて${low}回から`, { last });
  }

  if (isStalled(history, topWeight, high)) {
    // 軽い重量では10%が刻み幅に届かないので、最低でも1刻みは下げる
    const deloadWeight = Math.min(roundToInc(topWeight * 0.9, inc), roundToInc(topWeight - inc, inc));
    if (deloadWeight > 0) {
      return result(repeat(setCount, deloadWeight, high),
        `${topWeight}kgで3回続けて伸びていない → 一度重量を下げてフォーム重視(${deloadWeight}kg)`,
        { last, deload: true });
    }
  }

  return result(
    lastSets.slice(0, setCount).map((s) => ({
      weight: s.weight ?? topWeight,
      reps: Math.min(s.reps + 1, high),
    })),
    '同じ重量で1回ずつ伸ばす',
    { last },
  );
}

/**
 * 今の重量で伸びが止まっているか。次をすべて満たすときだけ true。
 *  1) 今の重量で直近3回続けて目標未達。
 *     重量が違う記録に当たったら打ち切る(遡って以前の同重量の記録まで数えると、
 *     デロード → 重量アップした直後の1回目で誤判定する)
 *  2) 3回の間に総量(重量×回数)が増えていない。
 *     回数が少しずつ伸びている途中で重量を下げさせないため
 *  3) 3回とも全セット同じ回数、ではない。
 *     例: 12/12/12 が続くのは限界ではなく、決めた回数で止めているだけのことが多い。
 *     本当に限界なら 12/10/8 のように後半のセットで落ちる
 */
function isStalled(history, topWeight, high) {
  const streak = [];
  for (const w of history) {
    const sets = countedSets(w);
    if (topWeightOf(sets) !== topWeight) break;
    streak.push(sets);
    if (streak.length === 3) break;
  }
  if (streak.length < 3) return false;
  if (!streak.every((sets) => sets.some((s) => s.reps < high))) return false;
  const total = (sets) => sets.reduce((sum, s) => sum + (s.weight || 0) * s.reps, 0);
  if (total(streak[0]) > total(streak[2])) return false;
  return !streak.every((sets) => sets.every((s) => s.reps === sets[0].reps));
}

/**
 * サーキットの次のレベル。
 * 同じレベルで「楽」が EASY_STREAK 回続いたら1段上を初期値にする(手応え未入力の回は数えない)。
 * 「きつい」が続いても自動では下げない — 完遂できているなら狙いどおりの負荷なので、回数だけ伝える。
 * @param {any[]} records この種目の記録(通常トレが混ざっていてもよい)
 * @returns {{level: number|null, lastLevel: number|null, lastRpe: number|null, raised: boolean, hardStreak: number}}
 */
export function suggestLevel(records) {
  const recs = records
    .filter((w) => isCircuitRecord(w) && maxLevel(w) > 0)
    .sort((a, b) => b.date.localeCompare(a.date));
  if (recs.length === 0) {
    return { level: null, lastLevel: null, lastRpe: null, raised: false, hardStreak: 0 };
  }
  const rpeOf = (w) => (w.sets || [])[0]?.rpe ?? null;
  const lastLevel = maxLevel(recs[0]);
  const rpes = [];
  for (const w of recs) {
    if (maxLevel(w) !== lastLevel) break;
    if (rpeOf(w) != null) rpes.push(rpeOf(w));
  }
  const streak = (v) => {
    const i = rpes.findIndex((r) => r !== v);
    return i === -1 ? rpes.length : i;
  };
  const raised = streak(1) >= EASY_STREAK && lastLevel < LEVEL_MAX;
  return {
    level: raised ? lastLevel + 1 : lastLevel,
    lastLevel, lastRpe: rpeOf(recs[0]), raised, hardStreak: streak(3),
  };
}

/**
 * セット内容の表示用文字列。重量がそろっていれば "40kg×10/10/8"、違えば "40kg×10 / 35kg×10"
 * @param {{weight: number|null, reps: number|null}[]} sets
 */
export function describeSets(sets) {
  if (sets.length === 0) return '';
  const same = sets.every((s) => s.weight === sets[0].weight);
  const reps = (s) => s.reps ?? '-';
  if (!same) return sets.map((s) => `${s.weight ?? 0}kg×${reps(s)}`).join(' / ');
  const joined = sets.map(reps).join('/');
  return sets[0].weight == null ? `${joined}回` : `${sets[0].weight}kg×${joined}`;
}

/** 今日の目標の表示用文字列。例 "40kg × 8回 × 3セット"、回数が違えば "40kg×10/9/8" */
export function describeTarget(sets) {
  const { weight, reps } = sets[0];
  if (!sets.every((s) => s.weight === weight && s.reps === reps)) return describeSets(sets);
  return `${weight == null ? '' : `${weight}kg × `}${reps}回 × ${sets.length}セット`;
}

/** 次の重量。刻み幅の倍数のうち、今より重くて最も軽いもの(刻みから外れた重量でも上がりすぎない) */
function nextWeight(weight, inc) {
  return Math.round(Math.floor((weight + inc) / inc + 1e-9) * inc * 100) / 100;
}

/** increment刻みに丸める(0.5kg未満の端数を防ぐ) */
function roundToInc(weight, inc) {
  return Math.round(Math.round(weight / inc) * inc * 100) / 100;
}
