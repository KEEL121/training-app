// @ts-check
// body.js — 体組成入力(体重・体脂肪率)

import { el, todayStr, formatDateJa } from '../util.js';
import { get, put, getSetting } from '../db.js';
import { toast, confirmDialog } from '../ui/components.js';
import { icon } from '../ui/icons.js';
import { createStepper } from '../ui/stepper.js';
import { navigate } from '../router.js';

/** #/body(今日)または #/body/:date(編集) */
export async function render(container, params) {
  const cutoff = (await getSetting('dateCutoff', { hour: 3 })).hour;
  const date = params.date || todayStr(cutoff);
  const existing = await get('body', date);
  const isEdit = !!(existing && !existing.deletedAt);

  const init = {
    weightKg: existing?.weightKg ?? null,
    bodyFatPct: existing?.bodyFatPct ?? null,
  };

  container.append(
    el('div', { class: 'view-header' },
      el('button', { class: 'back-btn', 'aria-label': '戻る', onClick: () => navigate(params.date ? '/history' : '/') }, icon('chevronLeft')),
      el('div', { class: 'grow' },
        el('h1', { text: '体組成を記録' }),
        el('div', { class: 'caption', text: formatDateJa(date, true) }),
      ),
    ),
  );

  const weightStepper = createStepper({ value: init.weightKg, step: 0.1, unit: 'kg', decimal: true, min: 20, max: 300 });
  const fatStepper = createStepper({ value: init.bodyFatPct, step: 0.1, unit: '%', decimal: true, min: 1, max: 60 });

  container.append(
    el('div', { class: 'card mb-4' },
      el('div', { class: 'field' }, el('div', { class: 'field-label', text: '体重' }), weightStepper.root),
      el('div', { class: 'field' }, el('div', { class: 'field-label', text: '体脂肪率(任意)' }), fatStepper.root),
    ),
  );

  container.append(el('div', { class: 'cta-bar' },
    el('button', { class: 'btn btn-primary btn-cta', text: '保存', onClick: async () => {
      const weightKg = weightStepper.get();
      const bodyFatPct = fatStepper.get();
      if (!weightKg || weightKg < 20 || weightKg > 300) {
        toast('体重を入力してください(20〜300kg)');
        return;
      }
      if (isEdit && !params.date) {
        const ok = await confirmDialog('上書き確認',
          `${formatDateJa(date)}の記録(${existing.weightKg}kg)を上書きしますか?`,
          { okLabel: '上書き' });
        if (!ok) return;
      }
      await put('body', {
        ...(existing || {}),
        date, weightKg,
        bodyFatPct: bodyFatPct && bodyFatPct >= 1 && bodyFatPct <= 60 ? bodyFatPct : null,
        muscleKg: existing?.muscleKg ?? null,
        source: 'manual',
        note: existing?.note || '',
        deletedAt: null,
      });
      toast(`💪 体重 ${weightKg}kg を記録しました`);
      navigate(params.date ? '/history' : '/');
    } }),
  ));
}
