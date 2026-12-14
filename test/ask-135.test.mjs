import assert from 'node:assert/strict';
import {
  ASK_LIMITS, askCardHtml, askSummaryHtml, askToolResult, askToolSchema,
  collectAnswers, normalizeQuestions,
} from '../js/ask.js';
import { escapeHtml } from '../js/markdown.js';

const schema = askToolSchema().function.parameters.properties;
const fields = schema.questions.items.properties;
assert.equal(schema.intro.maxLength, ASK_LIMITS.introLength);
assert.equal(schema.questions.maxItems, ASK_LIMITS.questions);
assert.equal(fields.question.maxLength, ASK_LIMITS.questionLength);
assert.equal(fields.options.maxItems, ASK_LIMITS.options);
assert.equal(fields.options.items.maxLength, ASK_LIMITS.optionLength);

// Окончания различаются за прежними пределами и варианта (160), и ответа (600).
const question = 'Как продолжить историю?';
const prefix = 'Оставить письмо, не дожидаясь ответа. '.repeat(18);
const first = prefix + 'Уехать домой.';
const second = prefix + 'Уехать в <город> & найти автора.';
const word = 'А'.repeat(900) + 'Б';
const ask = normalizeQuestions({ questions: [{
  question, multiple: true, maxSelections: 2,
  options: [first, { label: second }, first.toUpperCase(), word, 'Нет'],
}] });
assert.deepEqual(ask.questions[0].options, [first, second, word, 'Нет']);
const live = askCardHtml(ask, escapeHtml, { live: true });
assert.equal(live.match(/\bask-opt-wide\b/g)?.length, 3);
assert.match(live, /class="ask-opts multi"[^>]*data-max="2"/);
assert.ok(live.includes(`<span class="ask-opt-label">${escapeHtml(second)}</span>`));
assert.ok(live.includes(`<span class="ask-opt-label">${word}</span>`));
assert.ok(!live.includes('<город>'));
assert.doesNotMatch(askCardHtml({ questions: [{ question, options: ['Да', 'Нет'] }] }), /ask-opt-wide/);

const free = 'Мой вариант: ' + 'я'.repeat(480);
const picks = [second, word];
const answer = [second, word, free].join(', ');
const answers = collectAnswers(ask.questions, [{ index: 0, picks: [second, second, prefix, word], free }]);
assert.deepEqual(answers, [{ q: question, a: answer, picks, free }]);
assert.deepEqual(askToolResult({ answers }), { ok: true, answers: [{ question, answer, selected: picks }] });

const saved = JSON.parse(JSON.stringify({ ...ask, answers }));
const summary = askSummaryHtml(saved, escapeHtml);
assert.ok(summary.includes(`>${escapeHtml(answer)}</span>`));
assert.match(summary, /class="ask-summary-detail" hidden/);
const detail = askCardHtml(saved, escapeHtml);
assert.match(detail, /data-ask-opt="0:0"[^>]*aria-pressed="false" disabled/);
assert.match(detail, /data-ask-opt="0:1"[^>]*aria-pressed="true" disabled/);
assert.match(detail, /data-ask-opt="0:2"[^>]*aria-pressed="true" disabled/);
assert.ok(detail.includes(`<span class="ask-answer-text">${escapeHtml(answer)}</span>`));

// Ранее строку резали, даже если все части сохранились в истории.
const oldPicks = Array.from({ length: 5 }, (_, i) => `${i}-${'в'.repeat(145)}`);
const full = [...oldPicks, 'Свой текст'].join(', ');
const old = {
  questions: [{ question, options: oldPicks, multiple: true }],
  answers: [{ q: question, a: full.slice(0, 600), picks: oldPicks, free: 'Свой текст' }],
};
assert.ok(askCardHtml(old).includes(`>${full}</span>`));
assert.ok(askSummaryHtml(old).includes(`>${full}</span>`));

// Защитные лимиты не режут суррогатную пару и не обрезают сумму допустимых выборов.
const edge = 'x'.repeat(ASK_LIMITS.optionLength - 1) + '\u{1D11E}';
const options = Array.from({ length: ASK_LIMITS.options + 1 }, (_, i) => String.fromCharCode(65 + i) + edge.slice(1));
const bounded = normalizeQuestions({
  intro: 'и'.repeat(ASK_LIMITS.introLength + 1),
  questions: [{ question: 'в'.repeat(ASK_LIMITS.questionLength + 1), multiple: true, options: options.map((s) => s + 'лишнее') }],
});
const all = options.slice(0, ASK_LIMITS.options);
assert.equal(bounded.intro.length, ASK_LIMITS.introLength);
assert.equal(bounded.questions[0].question.length, ASK_LIMITS.questionLength);
assert.deepEqual(bounded.questions[0].options, all);
const result = collectAnswers(bounded.questions, [{ index: 0, picks: all }]);
assert.equal(result[0].a, all.join(', '));
assert.deepEqual(askToolResult({ answers: result }).answers[0].selected, all);

console.log('Опросник: длинные варианты, выбор модели, итоги и лимиты — OK');
