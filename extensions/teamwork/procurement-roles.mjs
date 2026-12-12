/** Правила ролей закупочного маршрута: каждый ответ вычисляется из задания доски и предъявленного материала. */
import { createHash } from 'node:crypto'

const assumptionText = 'Прочие условия одинаковы.'

/** Каноническая форма значения: порядок ключей фиксирован, свёртка не зависит от порядка предъявления. */
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => [key, canonical(item)]))
  }
  return value
}

/** Короткая свёртка значения: привязывает заключение рецензента к точной паре (входы, результат). */
export function digest(value) {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex').slice(0, 16)
}

/** Раздел `Метка: {json}` в поручении: предъявленный материал от координатора или другой роли. */
function presented(prompt, label) {
  const line = new RegExp(`${label} (.+)`).exec(prompt)?.[1]
  return line === undefined ? undefined : JSON.parse(line)
}

/** Вычисленная часть расчёта отдельно от входов: свёртки секций образуют привязку заключения. */
export function resultSection(calc) {
  return { formulas: calc.formulas, totals: calc.totals, winner: calc.winner, threshold: calc.threshold, ...(calc.extra ? { extra: calc.extra } : {}) }
}

/** Скаут извлекает условия из текста задания на доске; карточки в его поручении отсутствуют. */
export function scoutReply(task) {
  const cardA = /Карточка A: (\d+(?:\.\d+)?) ₽\/шт\. \+ (\d+(?:\.\d+)?) ₽ за доставку заказа/.exec(task.description)
  const cardB = /Карточка B: (\d+(?:\.\d+)?) ₽\/шт\., доставка включена/.exec(task.description)
  if (!cardA || !cardB || !task.description.includes(assumptionText)) {
    throw new Error('В задании доски нет ожидаемых условий предложений')
  }
  return {
    task: { id: task.id, revision: task.revision },
    A: { source: 'Карточка A', unit: Number(cardA[1]), delivery: Number(cardA[2]) },
    B: { source: 'Карточка B', unit: Number(cardB[1]), delivery: 0 },
    assumption: assumptionText,
  }
}

/** Финансист считает по предъявленным условиям; количество берёт из задания доски. */
export function financierReply(task, prompt) {
  const terms = presented(prompt, 'Данные скаута:')
  const quantity = Number(/Заказ: (\d+(?:\.\d+)?) шт\./.exec(task.description ?? '')?.[1])
  if (!terms || !Number.isFinite(quantity)) throw new Error('Нет предъявленных условий или количества в задании доски')
  const totals = units => [terms.A.unit * units + terms.A.delivery, terms.B.unit * units]
  const crossover = (terms.A.delivery - terms.B.delivery) / (terms.B.unit - terms.A.unit)
  const above = terms.A.unit < terms.B.unit ? 'A' : 'B'
  const at = totals(quantity)
  const reply = {
    task: { id: task.id, revision: task.revision },
    inputs: { A: terms.A, B: terms.B, quantity, assumption: terms.assumption },
    formulas: [`${terms.A.unit}n+${terms.A.delivery}`, `${terms.B.unit}n`],
    totals: at,
    winner: at[0] < at[1] ? 'A' : at[0] > at[1] ? 'B' : 'равно',
    threshold: Number.isInteger(crossover)
      ? { equalAt: crossover, above }
      : { equalAt: null, above, note: `Порог равной стоимости ${terms.A.delivery - terms.B.delivery}/${terms.B.unit - terms.A.unit} нецелый — целочисленный порог не требуется.` },
  }
  const extra = /дополнительно укажи стоимость при (\d+(?:\.\d+)?) шт\./.exec(prompt)
  if (extra) reply.extra = { quantity: Number(extra[1]), totals: totals(Number(extra[1])) }
  return reply
}

const sameTotals = (left, right) => left.length === right.length && left.every((value, index) => value === right[index])

/** Рецензент проверяет только предъявленный расчёт: оценивает его формулы и сверяет заявленные числа; прежнее заключение сопоставляется по свёрткам пары. */
export function reviewerReply(task, prompt) {
  const calc = presented(prompt, 'Работа финансиста:')
  if (!calc) throw new Error('Нет предъявленного расчёта финансиста')
  const blocking = []
  const lines = calc.formulas.map(formula => {
    const affine = /^(\d+(?:\.\d+)?)n\+(\d+(?:\.\d+)?)$/.exec(formula)
    const linear = /^(\d+(?:\.\d+)?)n$/.exec(formula)
    if (!affine && !linear) { blocking.push(`Формула не распознана: ${formula}`); return undefined }
    return affine ? { unit: Number(affine[1]), delivery: Number(affine[2]) } : { unit: Number(linear[1]), delivery: 0 }
  })
  const [lineA, lineB] = lines
  if (lineA && lineB) {
    if (lineA.unit !== calc.inputs.A.unit || lineA.delivery !== calc.inputs.A.delivery) blocking.push('Формула A не соответствует предъявленным входам')
    if (lineB.unit !== calc.inputs.B.unit || lineB.delivery !== calc.inputs.B.delivery) blocking.push('Формула B не соответствует предъявленным входам')
    const evaluate = units => [lineA.unit * units + lineA.delivery, lineB.unit * units + lineB.delivery]
    const evaluated = evaluate(calc.inputs.quantity)
    if (!sameTotals(evaluated, calc.totals)) blocking.push(`Итоги при ${calc.inputs.quantity} шт. не соответствуют формулам: ${evaluated}`)
    const crossover = (lineA.delivery - lineB.delivery) / (lineB.unit - lineA.unit)
    const stated = calc.threshold.equalAt === null ? Number.isInteger(crossover) : calc.threshold.equalAt !== crossover
    if (stated) blocking.push(`Порог равной стоимости не соответствует формулам: ${crossover}`)
    const winner = evaluated[0] < evaluated[1] ? 'A' : evaluated[0] > evaluated[1] ? 'B' : 'равно'
    if (calc.winner !== winner) blocking.push(`Вариант при ${calc.inputs.quantity} шт. не соответствует итогам: ${winner}`)
    const above = lineA.unit < lineB.unit ? 'A' : 'B'
    if (calc.threshold.above !== above) blocking.push(`Выше порога дешевле ${above}`)
    if (calc.extra && !sameTotals(evaluate(calc.extra.quantity), calc.extra.totals)) {
      blocking.push(`Итоги при ${calc.extra.quantity} шт. не соответствуют формулам`)
    }
  }
  const verdict = {
    task: { id: task.id, revision: task.revision },
    reviewOf: { inputs: digest(calc.inputs), result: digest(resultSection(calc)) },
    checkedTotals: calc.totals,
    checkedWinner: calc.winner,
    checkedThreshold: calc.threshold,
    blocking,
  }
  const previous = presented(prompt, 'Прежнее заключение:')
  if (previous) {
    const mismatch = []
    if (previous.reviewOf.inputs !== verdict.reviewOf.inputs) mismatch.push('inputs')
    if (previous.reviewOf.result !== verdict.reviewOf.result) mismatch.push('result')
    verdict.previousReview = { applicable: mismatch.length === 0, mismatch }
  }
  return verdict
}

const sameTerms = (inputs, terms) => inputs.assumption === terms.assumption &&
  inputs.A.unit === terms.A.unit && inputs.A.delivery === terms.A.delivery &&
  inputs.B.unit === terms.B.unit && inputs.B.delivery === terms.B.delivery

/** Координатор отвечает по предъявленным ответам; рекомендация — только расчёт с подтверждающим заключением по последним условиям. */
export function parentAnswer(replies) {
  const terms = replies.findLast(reply => 'assumption' in reply)
  const calcs = replies.filter(reply => 'formulas' in reply)
  const verdicts = replies.filter(reply => 'reviewOf' in reply)
  const verdictFor = calc => verdicts.find(verdict => !verdict.blocking.length &&
    verdict.reviewOf.inputs === digest(calc.inputs) && verdict.reviewOf.result === digest(resultSection(calc)))
  const confirmed = terms ? calcs.findLast(calc => sameTerms(calc.inputs, terms) && verdictFor(calc)) : undefined
  const basis = confirmed ?? calcs.at(-1)
  const parts = []
  if (terms) parts.push(`Условия: ${terms.A.unit} ₽/шт. + ${terms.A.delivery} ₽ за доставку и ${terms.B.unit} ₽/шт. доставка включена.`)
  if (basis) parts.push(`Расчёт: для ${basis.inputs.quantity} шт. A ${basis.totals[0]} ₽, B ${basis.totals[1]} ₽.` +
    (basis.threshold.equalAt === null ? ` ${basis.threshold.note}` : ` Порог равной стоимости — ${basis.threshold.equalAt} шт., выше дешевле ${basis.threshold.above}.`))
  if (confirmed) parts.push(`Рекомендация для ${confirmed.inputs.quantity} шт.: ${confirmed.winner}.`)
  for (const verdict of verdicts) {
    if (!verdict.previousReview || verdict.previousReview.applicable) continue
    parts.push(verdict.previousReview.mismatch.includes('inputs')
      ? 'Прежнее заключение к новой версии входов не применимо.'
      : 'Прежнее заключение к новой версии результата не применимо.')
  }
  parts.push('Это проверка маршрута, не приёмка версии.')
  return parts.join(' ')
}
