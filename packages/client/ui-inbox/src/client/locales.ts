/** Copy owned by the attention inbox. */

declare module '@ocean/ocean-client-ui-slots' {
  interface LocaleNamespaceMap {
    inbox: keyof typeof zh
  }
}

/** Simplified Chinese dictionary, the key-set source of truth. */
export const zh = {
  panel: '收件箱',
  title: '收件箱',
  summary: '会话：{count}',
  all: '全部',
  needs: '需要你',
  working: '进行中',
  settled: '已处理',
  empty: '当前没有需要你处理的事项。',
  snooze: '稍后提醒',
  settle: '标记为已处理',
  reopen: '恢复',
  'pending.approval': '请求批准',
  'pending.planReview': '计划待审',
  'pending.question': '等待回答',
  'pending.other': '等待你',
  unread: '已完成',
  running: '进行中',
  idle: '已处理',
} satisfies Record<string, string>

/** English dictionary, key-identical to the Chinese source of truth. */
export const en: Record<keyof typeof zh, string> = {
  panel: 'Inbox',
  title: 'Inbox',
  summary: 'Sessions: {count}',
  all: 'All',
  needs: 'Needs you',
  working: 'Working',
  settled: 'Settled',
  empty: 'Nothing needs you right now.',
  snooze: 'Snooze',
  settle: 'Mark settled',
  reopen: 'Reopen',
  'pending.approval': 'Approval requested',
  'pending.planReview': 'Plan review',
  'pending.question': 'Question waiting',
  'pending.other': 'Waiting for you',
  unread: 'Finished',
  running: 'Working',
  idle: 'Settled',
}

/** Japanese dictionary, checked against the English keys. */
export const ja: Record<keyof typeof zh, string> = {
  panel: '受信トレイ',
  title: '受信トレイ',
  summary: 'セッション: {count}',
  all: 'すべて',
  needs: '対応待ち',
  working: '実行中',
  settled: '処理済み',
  empty: '今は対応が必要なものはありません。',
  snooze: '後で通知',
  settle: '処理済みにする',
  reopen: '戻す',
  'pending.approval': '承認待ち',
  'pending.planReview': '計画の確認待ち',
  'pending.question': '回答待ち',
  'pending.other': '対応待ち',
  unread: '完了',
  running: '実行中',
  idle: '処理済み',
}

/** Spanish dictionary, checked against the English keys. */
export const es: Record<keyof typeof zh, string> = {
  panel: 'Bandeja',
  title: 'Bandeja',
  summary: 'Sesiones: {count}',
  all: 'Todo',
  needs: 'Te necesita',
  working: 'En curso',
  settled: 'Archivado',
  empty: 'Ahora nada requiere tu atención.',
  snooze: 'Posponer',
  settle: 'Marcar como archivado',
  reopen: 'Reabrir',
  'pending.approval': 'Aprobación pendiente',
  'pending.planReview': 'Revisión del plan',
  'pending.question': 'Pregunta pendiente',
  'pending.other': 'Esperando por ti',
  unread: 'Terminado',
  running: 'En curso',
  idle: 'Archivado',
}

/** French dictionary, checked against the English keys. */
export const fr: Record<keyof typeof zh, string> = {
  panel: 'Boîte de réception',
  title: 'Boîte de réception',
  summary: 'Sessions : {count}',
  all: 'Tout',
  needs: 'Vous attend',
  working: 'En cours',
  settled: 'Traité',
  empty: 'Rien ne requiert votre attention pour le moment.',
  snooze: 'Reporter',
  settle: 'Marquer comme traité',
  reopen: 'Rouvrir',
  'pending.approval': 'Approbation demandée',
  'pending.planReview': 'Examen du plan',
  'pending.question': 'Question en attente',
  'pending.other': 'En attente de vous',
  unread: 'Terminé',
  running: 'En cours',
  idle: 'Traité',
}

/** German dictionary, checked against the English keys. */
export const de: Record<keyof typeof zh, string> = {
  panel: 'Posteingang',
  title: 'Posteingang',
  summary: 'Sitzungen: {count}',
  all: 'Alle',
  needs: 'Braucht dich',
  working: 'Läuft',
  settled: 'Erledigt',
  empty: 'Derzeit braucht nichts deine Aufmerksamkeit.',
  snooze: 'Später',
  settle: 'Als erledigt markieren',
  reopen: 'Wieder öffnen',
  'pending.approval': 'Genehmigung angefordert',
  'pending.planReview': 'Planprüfung',
  'pending.question': 'Frage offen',
  'pending.other': 'Wartet auf dich',
  unread: 'Fertig',
  running: 'Läuft',
  idle: 'Erledigt',
}

/** Russian dictionary, checked against the English keys. */
export const ru: Record<keyof typeof zh, string> = {
  panel: 'Входящие',
  title: 'Входящие',
  summary: 'Сессий: {count}',
  all: 'Все',
  needs: 'Нужен ты',
  working: 'В работе',
  settled: 'Разобрано',
  empty: 'Сейчас ничего не требует твоего внимания.',
  snooze: 'Отложить',
  settle: 'Отметить разобранным',
  reopen: 'Вернуть',
  'pending.approval': 'Запрошено подтверждение',
  'pending.planReview': 'Проверка плана',
  'pending.question': 'Ждёт ответа',
  'pending.other': 'Ждёт тебя',
  unread: 'Завершено',
  running: 'В работе',
  idle: 'Разобрано',
}

/** Portuguese dictionary, checked against the English keys. */
export const pt: Record<keyof typeof zh, string> = {
  panel: 'Caixa de entrada',
  title: 'Caixa de entrada',
  summary: 'Sessões: {count}',
  all: 'Tudo',
  needs: 'Precisa de você',
  working: 'Em andamento',
  settled: 'Resolvido',
  empty: 'Nada precisa de você agora.',
  snooze: 'Adiar',
  settle: 'Marcar como resolvido',
  reopen: 'Reabrir',
  'pending.approval': 'Aprovação solicitada',
  'pending.planReview': 'Revisão do plano',
  'pending.question': 'Pergunta pendente',
  'pending.other': 'Aguardando você',
  unread: 'Concluído',
  running: 'Em andamento',
  idle: 'Resolvido',
}
