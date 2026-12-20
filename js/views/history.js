// @ts-check
// history.js — 記録履歴(日付降順・編集・論理削除+Undo)

import { el, clear, formatDateJa, fmtNum } from '../util.js';
import { get, getAll, put, softDelete, restore, getSetting } from '../db.js';
import { volume, isCircuitRecord, maxLevel } from '../logic/stats.js';
import { workoutKcal, cardioKcal, resolveWeight } from '../logic/calories.js';
import { MUSCLE_GROUPS } from '../data/default-exercises.js';
import { toast, openActionMenu, openModal } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { navigate } from '../router.js';

const PAGE_DAYS = 14;

export async function render(container) {
  container.append(
    el('div', { class: 'view-header' }, el('h1', { text: '履歴' })),
  );

  const [workouts, cardio, bodies, exercises, profile] = await Promise.all([
    getAll('workouts'), getAll('cardio'), getAll('body'), getAll('exercises'), getSetting('profile'),
  ]);
  const exById = Object.fromEntries(exercises.map((e) => [e.id, e]));

  // 日付ごとにまとめる
  /** @type {Map<string, {workouts: any[], cardio: any[], body: any|null}>} */
  const byDate = new Map();
  const bucket = (d) => {
    if (!byDate.has(d)) byDate.set(d, { workouts: [], cardio: [], body: null });
    return byDate.get(d);
  };
  workouts.forEach((w) => bucket(w.date).workouts.push(w));
  cardio.forEach((c) => bucket(c.date).cardio.push(c));
  bodies.forEach((b) => { bucket(b.date).body = b; });

  const dates = [...byDate.keys()].sort((a, b) => b.localeCompare(a));

  if (dates.length === 0) {
    container.append(el('div', { class: 'empty-state' },
      el('div', { class: 'empty-emoji', text: '📋' }),
      el('p', { text: 'まだ記録がありません。今日のトレーニングから始めましょう。' }),
      el('button', { class: 'btn btn-primary', text: '記録をつける', onClick: () => navigate('/workout') }),
    ));
    return;
  }

  const listWrap = el('div', {});
  container.append(listWrap);

  let shown = 0;
  const moreBtn = el('button', { class: 'btn btn-cta mt-2', text: 'さらに表示', onClick: showMore });
  container.append(moreBtn);

  function showMore() {
    const slice = dates.slice(shown, shown + PAGE_DAYS);
    shown += slice.length;
    for (const date of slice) listWrap.append(dayBlock(date, byDate.get(date)));
    moreBtn.hidden = shown >= dates.length;
  }

  function dayBlock(date, group) {
    const block = el('div', { class: 'mb-4' },
      el('div', { class: 'section-title', text: formatDateJa(date, true) }),
    );

    // 体組成
    if (group.body) {
      const b = group.body;
      block.append(itemRow(
        'scale',
        '体組成',
        `${b.weightKg}kg${b.bodyFatPct != null ? ` / 体脂肪 ${b.bodyFatPct}%` : ''}`,
        [
          { label: '編集', iconName: 'edit', onSelect: () => navigate(`/body/${b.date}`) },
          delAction('body', b.date, '体組成記録'),
        ],
        () => navigate(`/body/${b.date}`),
      ));
    }

    // 筋トレ
    for (const w of group.workouts) {
      const ex = exById[w.exerciseId];
      const sets = (w.sets || []).filter((s) => s.done !== false);
      const maxW = sets.length ? Math.max(...sets.map((s) => s.weight || 0)) : 0;
      const weightKg = resolveWeight(w.date, bodies, profile);
      // サーキット由来の記録はカロリーをセッション全体の有酸素記録側に計上済みなので、
      // ここで「約0kcal」と出さない
      const circuit = isCircuitRecord(w);
      // kcal の表示有無は calories.js と同じく durationMin の値で決める(0 = 別レコードで計上済み)。
      // 初期版のサーキット記録は durationMin:1 でカロリーが合計に入っているので、表示も出す
      const kcalStr = ex && weightKg && w.durationMin !== 0
        ? ` / 約${workoutKcal(w, ex, weightKg).kcal}kcal` : '';
      block.append(itemRow(
        'dumbbell',
        ex ? ex.name : '(削除された種目)',
        circuit
          ? `${circuitSub(w)}${kcalStr}`
          : `${maxW}kg × ${sets.map((s) => s.reps).join('/')} ・ ${fmtNum(volume(w))}kg${kcalStr}`,
        [
          { label: '編集', iconName: 'edit', onSelect: () => navigate(`/workout-rec/${w.id}`) },
          // サーキットの記録はマシンとレベルが対になっているので、付け替えの対象にしない
          ...(circuit ? [] : [{ label: '種目を変更', iconName: 'dumbbell', onSelect: () => changeExercise(w) }]),
          delAction('workouts', w.id, ex ? ex.name : '記録'),
        ],
        () => navigate(`/workout-rec/${w.id}`),
      ));
    }

    // 有酸素
    for (const c of group.cardio) {
      const ex = exById[c.exerciseId];
      const weightKg = resolveWeight(c.date, bodies, profile);
      const kcalStr = ex && weightKg ? ` / 約${cardioKcal(c, ex, weightKg)}kcal` : '';
      block.append(itemRow(
        'run',
        ex ? ex.name : '(削除された種目)',
        `${c.durationMin}分${c.distanceKm ? ` / ${c.distanceKm}km` : ''}${kcalStr}`,
        [
          { label: '編集', iconName: 'edit', onSelect: () => navigate(`/cardio/${c.id}`) },
          delAction('cardio', c.id, ex ? ex.name : '記録'),
        ],
        () => navigate(`/cardio/${c.id}`),
      ));
    }
    return block;
  }

  /**
   * サーキット記録のサブタイトル。
   * 新形式はレベル(+手応え)、概算kgで入力していた時期の旧記録は kg を出す。
   * 素の値をそのまま出すと "0kg × ・ 0kg" になってしまうため分けている。
   */
  function circuitSub(w) {
    const lv = maxLevel(w);
    if (lv > 0) {
      const rpe = (w.sets || [])[0]?.rpe;
      const rpeLabel = { 1: '楽', 2: '適正', 3: 'きつい' }[rpe];
      return `レベル ${lv}${rpeLabel ? `(${rpeLabel})` : ''} ・ サーキット`;
    }
    const kg = Math.max(0, ...(w.sets || []).map((s) => s.weight || 0));
    return kg > 0 ? `約${kg}kg ・ サーキット` : 'サーキット';
  }

  function itemRow(iconName, title, sub, actions, onTap) {
    return el('div', { class: 'list-item' },
      icon(iconName),
      el('div', { class: 'li-main', onClick: onTap },
        el('div', { class: 'li-title', text: title }),
        el('div', { class: 'li-sub', text: sub }),
      ),
      el('button', { class: 'btn btn-ghost', 'aria-label': 'メニュー', onClick: (e) => {
        e.stopPropagation();
        openActionMenu(actions);
      } }, icon('more', 18)),
    );
  }

  /** 別の種目で付けてしまった記録を、正しい種目に付け替える(重量・回数・日付はそのまま) */
  function changeExercise(w) {
    const select = el('select', { 'aria-label': '変更先の種目' },
      ...MUSCLE_GROUPS.map((g) => el('optgroup', { label: g.label },
        ...exercises
          .filter((e) => e.type === 'strength' && e.muscleGroup === g.key)
          .sort((a, b) => a.sortOrder - b.sortOrder)
          .map((e) => el('option', { value: e.id, text: e.name })))),
    );
    select.value = w.exerciseId;
    const move = async (toId) => {
      const rec = await get('workouts', w.id);
      rec.exerciseId = toId;
      await put('workouts', rec);
      navigate('/history'); // 再描画
    };
    const close = openModal(el('div', {},
      el('h2', { text: '種目を変更' }),
      el('p', { class: 'caption mb-2', text: `${formatDateJa(w.date, true)}の「${exById[w.exerciseId]?.name || '(削除された種目)'}」を、別の種目の記録にします。重量と回数はそのままです。` }),
      el('div', { class: 'field' }, select),
      el('button', { class: 'btn btn-primary btn-cta mt-2', text: '変更する', onClick: async () => {
        const from = w.exerciseId;
        const to = select.value;
        if (!to || to === from) { close(); return; }
        // 同じ日に同じ種目の記録が2つあると、記録画面の「続きから」が片方しか開けない
        if (workouts.some((x) => x.date === w.date && x.exerciseId === to && !isCircuitRecord(x))) {
          toast(`この日は「${exById[to].name}」の記録がもうあります`);
          return;
        }
        close();
        await move(to);
        toast(`「${exById[to].name}」に変更しました`, { actionLabel: '取り消す', onAction: () => move(from) });
      } }),
    ));
  }

  function delAction(store, key, label) {
    return {
      label: '削除', iconName: 'trash', danger: true,
      onSelect: async () => {
        await softDelete(store, key);
        toast(`「${label}」を削除しました`, {
          actionLabel: '取り消す',
          onAction: async () => { await restore(store, key); navigate('/history'); },
        });
        navigate('/history'); // 再描画
      },
    };
  }

  showMore();
}
