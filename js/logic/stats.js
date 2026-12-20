// @ts-check
// stats.js — ボリューム・推定1RM・週次集計(純ロジック・UI非依存)
// 週は月曜開始

import { weekStart, parseLocal, localDateStr } from '../util.js';
import { workoutKcal, cardioKcal, resolveWeight } from './calories.js';

/**
 * @typedef {Object} WorkoutSet
 * @property {number|null} [weight] 通常トレの重量(kg)
 * @property {number|null} [reps]   回数
 * @property {number|null} [level]  サーキットのゴム負荷レベル(1〜LEVEL_MAX)
 * @property {number|null} [rpe]    サーキットの体感 1=楽 2=適正 3=きつい
 * @property {boolean} [done]
 */

/**
 * サーキット由来の記録か。
 * durationMin に 0 を書くのは circuit.js だけ(通常記録は null)。
 * ただし過去に「同日のサーキット記録に通常トレが合流した」レコード
 * (durationMin:0 かつ回数あり)は通常記録として扱う — そうしないと通常グラフ・
 * 自己ベスト★・プリフィルのすべてから消え、記録がどこにも表示されなくなる。
 * サーキットのレベル記録は reps:null なので誤爆しない。
 *
 * 初期版のサーキットは durationMin に 1(マシン1分)を書いていたため、
 * note==='サーキット' かつ回数なし の記録もサーキットとして扱う。
 * これを拾わないと、通常トレの部位ローテーションやグラフに概算kgの記録が混ざる。
 *
 * ★制約: workouts の durationMin をユーザー入力可能にしてはいけない。
 *   0 を入れた通常記録が静かにサーキット扱いになる。
 * ※ calories.js は 0 という「値」自体が計算に必要なので、置き換えないこと。
 */
export function isCircuitRecord(workout) {
  const hasReps = (workout.sets || []).some((s) => (s.reps || 0) > 0);
  if (hasReps) return false;
  if (workout.durationMin === 0) return true;
  return workout.durationMin === 1 && workout.note === 'サーキット'; // 初期版の記録
}

/**
 * 今の「重さの数え方」で付けた記録か。
 * 台の重さを含めるかどうかなど、数え方を途中で変えた種目は weightBasisFrom に変えた日が入る。
 * それより前の記録は数字の意味が違うので、自己ベスト・重量グラフ・今日の目標には混ぜない
 * (元の数え方は後から分からないことがあるため、換算はせず分けるだけにする)。
 */
export function isCurrentBasis(exercise, workout) {
  return !exercise?.weightBasisFrom || workout.date >= exercise.weightBasisFrom;
}

/**
 * 記録内の最大レベル(サーキットのゴム負荷)
 * @returns {number} 0 = レベル記録なし(未完了セットのみの場合も含む)
 */
export function maxLevel(workout) {
  let best = 0;
  for (const s of workout.sets || []) {
    if (s.done === false || !s.level) continue;
    best = Math.max(best, s.level);
  }
  return best;
}

/** 1記録のトレーニングボリューム(Σ 重量×回数、完了セットのみ) */
export function volume(workout) {
  return (workout.sets || [])
    .filter((s) => s.done !== false)
    .reduce((sum, s) => sum + (s.weight || 0) * (s.reps || 0), 0);
}

/** 推定1RM(Epley式: w × (1 + reps/30))。記録内の最大値 */
export function e1RM(workout) {
  let best = 0;
  for (const s of workout.sets || []) {
    if (s.done === false || !s.weight || !s.reps) continue;
    best = Math.max(best, s.weight * (1 + s.reps / 30));
  }
  return Math.round(best * 10) / 10;
}

/** 記録内の最大重量 */
export function maxWeight(workout) {
  let best = 0;
  for (const s of workout.sets || []) {
    if (s.done === false || !s.weight) continue;
    best = Math.max(best, s.weight);
  }
  return best;
}

/**
 * 週次ボリューム集計(部位別)
 * @returns {Map<string, Object<string, number>>} 週開始日 → {muscleGroup: volume}
 */
export function weeklyVolumeByGroup(workouts, exerciseById) {
  const map = new Map();
  for (const w of workouts) {
    const ex = exerciseById[w.exerciseId];
    if (!ex) continue;
    const wk = weekStart(w.date);
    if (!map.has(wk)) map.set(wk, {});
    const bucket = map.get(wk);
    const g = ex.muscleGroup || 'other';
    bucket[g] = (bucket[g] || 0) + volume(w);
  }
  return map;
}

/**
 * 週次消費カロリー集計(筋トレ/有酸素別)
 * @returns {Map<string, {strength: number, cardio: number}>}
 */
export function weeklyKcal(workouts, cardioRecords, exerciseById, bodyRecords, profile) {
  const map = new Map();
  const bucket = (wk) => {
    if (!map.has(wk)) map.set(wk, { strength: 0, cardio: 0 });
    return map.get(wk);
  };
  for (const w of workouts) {
    const ex = exerciseById[w.exerciseId];
    const weight = resolveWeight(w.date, bodyRecords, profile);
    if (!ex || !weight) continue;
    bucket(weekStart(w.date)).strength += workoutKcal(w, ex, weight).kcal;
  }
  for (const cr of cardioRecords) {
    const ex = exerciseById[cr.exerciseId];
    const weight = resolveWeight(cr.date, bodyRecords, profile);
    if (!ex || !weight) continue;
    bucket(weekStart(cr.date)).cardio += cardioKcal(cr, ex, weight);
  }
  return map;
}

/**
 * 体重の7日移動平均(不定期記録対応: 各記録日について過去7日間の平均)
 * @param {{date: string, weightKg: number}[]} bodyRecords 昇順ソート済みでなくてよい
 * @returns {{date: string, avg: number}[]}
 */
export function movingAvg7(bodyRecords, field = 'weightKg') {
  const recs = bodyRecords
    .filter((b) => b[field] != null && b[field] > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  return recs.map((r, i) => {
    const from = new Date(parseLocal(r.date));
    from.setDate(from.getDate() - 6);
    const fromStr = localDateStr(from);
    const window = recs.filter((x, j) => j <= i && x.date >= fromStr);
    const avg = window.reduce((s, x) => s + x[field], 0) / window.length;
    return { date: r.date, avg: Math.round(avg * 100) / 100 };
  });
}

/** 種目ごとの自己ベスト(最大重量)更新日を求める */
export function personalBests(workoutsOfExercise) {
  const sorted = [...workoutsOfExercise].sort((a, b) => a.date.localeCompare(b.date));
  const prDates = new Set();
  let best = 0;
  for (const w of sorted) {
    const mw = maxWeight(w);
    if (mw > best) {
      best = mw;
      prDates.add(w.date);
    }
  }
  return { best, prDates };
}
