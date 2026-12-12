/** Locale bundles for the agent-preset hero chip, header label, and management section. */

import { guideEn, guideJa, guideEs, guideFr, guideDe, guideRu, guidePt, guideZh, type PresetGuideKey } from './guide-locales.ts'

/** Match role names by stable preset id while preserving custom names for unknown roles. */
export const specialistKeys = [
  'teamwork-scout', 'teamwork-financier', 'teamwork-reviewer', 'teamwork-analyst',
  'teamwork-architect', 'teamwork-designer', 'teamwork-marketer', 'teamwork-product-manager',
  'teamwork-ops', 'teamwork-security', 'teamwork-generalist', 'teamwork-engineer',
  'teamwork-code-reviewer', 'teamwork-qa',
] as const

/** Locale keys these surfaces render. */
export type AgentPresetSettingsKey =
  | PresetGuideKey
  | typeof specialistKeys[number]
  | 'builtInGroup'
  | 'customGroup'
  | 'seatHint'
  | 'headerHint'
  | 'nav'
  | 'sectionIntro'
  | 'memory' | 'decision' | 'rule' | 'finding' | 'noteText' | 'noteSource'
  | 'noteAdd' | 'noteConfirm' | 'noteEdit' | 'noteDelete' | 'noteRemove' | 'noteCancel'
  | 'noteReload' | 'noteNotice' | 'noteInvalid' | 'noteConflict'
  | 'teamChat' | 'teamChatPending' | 'teamSetup'
  | 'teamParallel'
  | 'teamSave'
  | 'teamReset'
  | 'teamApproval'
  | 'teamPrimary'
  | 'teamFallback'
  | 'teamInherit'
  | 'teamNone'
  | 'teamPartial'
  | 'teamConflict'
  | 'teamLimitError'
  | 'projectHeading'
  | 'chooseProject'
  | 'inheritDefault'
  | 'projectLoading'
  | 'projectRetry'
  | 'projectDenied'
  | 'projectUnavailable'
  | 'setDefault'
  | 'view'
  | 'presetStandardName'
  | 'presetStandardDescription'
  | 'presetPtcName'
  | 'presetPtcDescription'
  | 'presetMinimalName'
  | 'presetMinimalDescription'
  | 'presetTeamworkName'
  | 'presetTeamworkDescription'
  | 'presetCordisName'
  | 'presetCordisDescription'
  | 'inUse'
  | 'noDescription'
  | 'brokenBadge'
  | 'switchRefused'
  | 'standardUnavailable'
  | 'close'
  | 'creatorDraft'
  | 'createPlugin'
  | 'createPluginDescription'
  | 'createPluginChecking'
  | 'createPluginUnavailable'
  | 'createPluginMissing'

/** English copy. */
export const en: Record<AgentPresetSettingsKey, string> = {
  ...guideEn,
  'teamwork-scout': 'Scout',
  'teamwork-financier': 'Financial analyst',
  'teamwork-reviewer': 'Reviewer',
  'teamwork-analyst': 'Analyst',
  'teamwork-architect': 'Architect',
  'teamwork-designer': 'Designer',
  'teamwork-marketer': 'Marketer',
  'teamwork-product-manager': 'Product manager',
  'teamwork-ops': 'Operations',
  'teamwork-security': 'Security',
  'teamwork-generalist': 'Generalist',
  'teamwork-engineer': 'Engineer',
  'teamwork-code-reviewer': 'Code reviewer',
  'teamwork-qa': 'QA tester',
  memory: 'Project memory',
  decision: 'Decision',
  rule: 'Rule',
  finding: 'Finding',
  noteText: 'Note',
  noteSource: 'Source',
  noteAdd: 'Add note',
  noteConfirm: 'Confirm note',
  noteEdit: 'Edit',
  noteDelete: 'Delete',
  noteRemove: 'Confirm deletion',
  noteCancel: 'Cancel',
  noteReload: 'Reload notes',
  noteNotice: 'Only this project’s team chat receives these notes. History keeps old versions. Never enter secrets.',
  noteInvalid: 'Check the note and source for credentials or invalid text.',
  noteConflict: 'Notes changed. Reload before saving.',
  teamChat: 'Open team chat',
  teamChatPending: 'The team chat is not visible yet. Try opening it again.',
  teamSetup: 'Team setup',
  teamParallel: 'Parallel assignments',
  teamSave: 'Save team',
  teamReset: 'Reset team',
  teamApproval: 'Choose specialists. To allow more models, enable model selection in Subagent settings.',
  teamPrimary: 'Primary',
  teamFallback: 'Fallback',
  teamInherit: 'Inherit',
  teamNone: 'None',
  teamPartial: 'Some providers are unavailable.',
  teamConflict: 'Another editor changed the team. Reload before saving.',
  teamLimitError: 'Enter a positive whole number within the host limit.',
  projectHeading: 'Preset for new chats in a project',
  chooseProject: 'Choose a project',
  inheritDefault: 'Use global default',
  projectLoading: 'Loading preset…',
  projectRetry: 'Reload project preset',
  projectDenied: 'You cannot read this project’s preset.',
  projectUnavailable: 'Unavailable',
  builtInGroup: 'Built-in', customGroup: 'Custom',
  sectionIntro: 'Choose the agent’s tools and how it works. Use Standard mode for everyday tasks, or Creator mode to add capabilities to Ocean.',

  seatHint: 'Choose the agent preset for your new task',
  headerHint: 'The agent preset chosen when this task started',
  nav: 'Agent presets',

  setDefault: 'Set as new task default',
  view: 'View configuration',

  presetStandardName: 'Standard mode',
  presetStandardDescription:
    'Work with code, files, and information. Suitable for most tasks, with search, editing, terminal commands, and other tools available as needed.',
  presetPtcName: 'PTC mode',
  presetPtcDescription:
    'Includes all Standard mode capabilities. Better suited to tasks that call tools in batches and then filter, organize, deduplicate, count, or summarize the results.',
  presetMinimalName: 'Minimal mode',
  presetMinimalDescription:
    'The agent uses a terminal and image reading, with context compaction. Useful for testing and comparing its basic performance.',
  presetTeamworkName: 'Teamwork',
  presetTeamworkDescription: 'A coordinator assigns tasks to specialists and arranges an independent review.',
  presetCordisName: 'Creator mode',
  presetCordisDescription:
    'Customize Ocean through conversation. Let the agent write plugins that add features or UI, or combine tools and prompts to create your own mode.',

  inUse: 'New task default',

  noDescription: 'No description.',
  brokenBadge: 'Failed to load',

  switchRefused: 'Could not switch to {name}: {reason}',
  standardUnavailable: 'Standard mode is unavailable. Restore it or choose another available mode.',

  close: 'Close',

  creatorDraft: 'Let the agent help me create a preset',
  createPlugin: 'Let the agent create a plugin',
  createPluginDescription: 'Enter Creator mode and make your own Ocean plugin',
  createPluginChecking: 'Checking whether Creator mode is available',
  createPluginUnavailable: 'Temporarily unavailable. Reopen this menu to retry',
  createPluginMissing: 'Creator mode is not included in this configuration',

}

/** Simplified Chinese copy. */
export const zh: Record<AgentPresetSettingsKey, string> = {
  ...guideZh,
  'teamwork-scout': '调研员',
  'teamwork-financier': '财务分析师',
  'teamwork-reviewer': '评审员',
  'teamwork-analyst': '分析师',
  'teamwork-architect': '架构师',
  'teamwork-designer': '设计师',
  'teamwork-marketer': '营销人员',
  'teamwork-product-manager': '产品经理',
  'teamwork-ops': '运维工程师',
  'teamwork-security': '安全专家',
  'teamwork-generalist': '通用助手',
  'teamwork-engineer': '工程师',
  'teamwork-code-reviewer': '代码评审员',
  'teamwork-qa': '测试工程师',
  memory: '项目记忆',
  decision: '决策',
  rule: '规则',
  finding: '结论',
  noteText: '记录',
  noteSource: '来源',
  noteAdd: '添加记录',
  noteConfirm: '确认记录',
  noteEdit: '编辑',
  noteDelete: '删除',
  noteRemove: '确认删除',
  noteCancel: '取消',
  noteReload: '重新加载记录',
  noteNotice: '只有本项目的团队对话会接收这些记录。历史中保留旧版本。请勿输入密钥。',
  noteInvalid: '检查记录和来源是否包含凭证或无效文本。',
  noteConflict: '记录已更改。请重新加载再保存。',
  teamChat: '打开团队对话',
  teamChatPending: '团队对话尚未显示，请重新打开。',
  teamSetup: '团队设置',
  teamParallel: '并行任务数',
  teamSave: '保存团队',
  teamReset: '重置团队',
  teamApproval: '选择专家。要添加模型，请在子代理设置中启用模型选择。',
  teamPrimary: '主模型',
  teamFallback: '备用模型',
  teamInherit: '继承',
  teamNone: '无',
  teamPartial: '部分提供商不可用',
  teamConflict: '团队设置已更改，请重新加载后保存',
  teamLimitError: '请输入主机限制内的正整数',
  projectHeading: '项目中新对话的预设',
  chooseProject: '选择项目',
  inheritDefault: '使用全局默认值',
  projectLoading: '正在加载预设…',
  projectRetry: '重新加载项目预设',
  projectDenied: '无权读取此项目的预设',
  projectUnavailable: '不可用',
  builtInGroup: '内置', customGroup: '自定义',
  sectionIntro: '选择 Agent 的工具和工作方式。日常任务用「标准模式」，扩展 Ocean 的能力用「创造模式」。',

  seatHint: '选择新任务使用的 Agent 预设',
  headerHint: '本任务的 Agent 预设，在任务开始时确定',
  nav: 'Agent 预设',

  setDefault: '设为新任务默认',
  view: '查看配置',

  presetStandardName: '标准模式',
  presetStandardDescription: '处理代码、文件和资料，适合大多数任务。Agent 会按需使用检索、编辑和终端等工具。',
  presetPtcName: 'PTC 模式',
  presetPtcDescription: '包含标准模式的所有能力，更适合批量调用工具，并对结果进行筛选、整理、去重、统计或汇总的任务。',
  presetMinimalName: '极简模式',
  presetMinimalDescription: 'Agent 使用终端和图片读取工具，并支持上下文压缩，适合测试和对比其基础表现。',
  presetTeamworkName: '团队协作',
  presetTeamworkDescription: '协调员将任务分配给专家并安排独立评审。',
  presetCordisName: '创造模式',
  presetCordisDescription: '用对话定制 Ocean：让 Agent 编写插件，添加新功能或界面；也能组合工具和提示词，创建自己的模式。',

  inUse: '新任务默认',

  noDescription: '暂无描述。',
  brokenBadge: '加载失败',

  switchRefused: '无法切换到「{name}」：{reason}',
  standardUnavailable: '标准模式不可用，请恢复该模式或选择其他可用模式。',

  close: '关闭',

  creatorDraft: '让 Agent 帮我创建预设模式',
  createPlugin: '让 Agent 创建插件',
  createPluginDescription: '进入创造模式，制作属于你的 Ocean 插件',
  createPluginChecking: '正在确认创造模式是否可用',
  createPluginUnavailable: '暂时不可用，请重新打开菜单重试',
  createPluginMissing: '当前配置未提供创造模式',

}

// The resolution itself is the shared fold in `ocean-agent-preset-registry/display`,
// re-exported here so every surface in this plugin reads one path; the
// Settings plugin list inlines the same fold over this plugin's dictionaries.
export { isBuiltInPreset, presetDisplayText } from '@ocean/ocean-agent-preset-registry/display'
export type { PresetDisplaySource, PresetDisplayText } from '@ocean/ocean-agent-preset-registry/display'

/** Japanese copy, checked against the English keys. */
export const ja = {
  ...guideJa,
  'teamwork-scout': '調査担当',
  'teamwork-financier': '財務担当',
  'teamwork-reviewer': 'レビュー担当',
  'teamwork-analyst': '分析担当',
  'teamwork-architect': '設計者',
  'teamwork-designer': 'デザイナー',
  'teamwork-marketer': 'マーケティング担当',
  'teamwork-product-manager': 'プロダクトマネージャー',
  'teamwork-ops': '運用担当',
  'teamwork-security': 'セキュリティ担当',
  'teamwork-generalist': '汎用担当',
  'teamwork-engineer': 'エンジニア',
  'teamwork-code-reviewer': 'コードレビュー担当',
  'teamwork-qa': 'テスト担当',
  memory: 'プロジェクトの記憶',
  decision: '決定',
  rule: 'ルール',
  finding: '確認結果',
  noteText: 'メモ',
  noteSource: '出典',
  noteAdd: 'メモを追加',
  noteConfirm: 'メモを確定',
  noteEdit: '編集',
  noteDelete: '削除',
  noteRemove: '削除を確定',
  noteCancel: 'キャンセル',
  noteReload: '再読み込み',
  noteNotice: 'このプロジェクトのチームチャットだけに共有されます。履歴に旧版が残ります。機密情報は入力しないでください。',
  noteInvalid: 'メモと出典に認証情報や無効な文字がないか確認してください。',
  noteConflict: 'メモが変更されました。再読み込みしてください。',
  teamChat: 'チームチャットを開く',
  teamChatPending: 'チームチャットはまだ表示されていません。もう一度開いてください。',
  teamSetup: 'チーム設定',
  teamParallel: '同時実行数',
  teamSave: '保存',
  teamReset: 'リセット',
  teamApproval: '担当者を選択します。モデルの追加にはサブエージェント設定でモデル選択を有効にしてください。',
  teamPrimary: 'メイン',
  teamFallback: '予備',
  teamInherit: '継承',
  teamNone: 'なし',
  teamPartial: '一部のプロバイダーは利用できません。',
  teamConflict: '設定が変更されました。保存前に再読み込みしてください。',
  teamLimitError: 'ホストの上限以内の正の整数を入力してください。',
  projectHeading: 'プロジェクト内の新しいチャットのプリセット',
  chooseProject: 'プロジェクトを選択',
  inheritDefault: '全体の既定値を使う',
  projectLoading: '読み込み中…',
  projectRetry: 'プリセットを再読み込み',
  projectDenied: 'このプロジェクトのプリセットを読み取れません。',
  projectUnavailable: '利用不可',
  'builtInGroup': '組み込み',
  'customGroup': 'カスタム',
  'sectionIntro': 'エージェントのツールと動作を選択します。日常的なタスクには標準モードを、Oceanに機能を追加するにはクリエイターモードを使用してください。',
  'seatHint': '新しいタスクのエージェントプリセットを選択',
  'headerHint': 'このタスクの開始時に選択されたエージェントプリセット',
  'nav': 'エージェントプリセット',
  'setDefault': '新しいタスクの既定に設定',
  'view': '設定を表示',
  'presetStandardName': '標準モード',
  'presetStandardDescription': 'コード、ファイル、情報を扱います。ほとんどのタスクに適しており、必要に応じて検索、編集、ターミナルコマンドなどのツールを利用できます。',
  'presetPtcName': 'PTCモード',
  'presetPtcDescription': '標準モードのすべての機能を含みます。ツールをまとめて呼び出し、その結果を絞り込み、整理、重複排除、集計、要約するタスクにより適しています。',
  'presetMinimalName': '最小構成モード',
  'presetMinimalDescription': 'エージェントはターミナルツールのみで作業します。基本性能のテストや比較に役立ちます。',
  presetTeamworkName: 'チーム作業',
  presetTeamworkDescription: 'コーディネーターが専門担当者にタスクを割り当て、独立したレビューを手配します。',
  'presetCordisName': 'クリエイターモード',
  'presetCordisDescription': '対話を通じてOceanをカスタマイズします。機能やUIを追加するプラグインの作成や、ツールとプロンプトを組み合わせた独自モードの作成をエージェントに依頼できます。',
  'inUse': '新しいタスクの既定',
  'noDescription': '説明はありません。',
  'brokenBadge': '読み込みに失敗しました',
  'switchRefused': '{name}に切り替えられませんでした: {reason}',
  'standardUnavailable': '標準モードは利用できません。復元するか、利用可能な別のモードを選択してください。',
  'close': '閉じる',
  'creatorDraft': 'エージェントにプリセットの作成を依頼',
  'createPlugin': 'エージェントにプラグインを作成してもらう',
  'createPluginDescription': 'クリエイターモードに入り、独自の Ocean プラグインを作成',
  'createPluginChecking': 'クリエイターモードが利用可能か確認中',
  'createPluginUnavailable': '一時的に利用できません。このメニューを開き直して再試行してください',
  'createPluginMissing': 'この構成にはクリエイターモードが含まれていません',
} satisfies Record<keyof typeof en, string>

/** Spanish dictionary, checked against the English keys. */
export const es = {
  ...guideEs,
  'teamwork-scout': 'Investigador',
  'teamwork-financier': 'Analista financiero',
  'teamwork-reviewer': 'Revisor',
  'teamwork-analyst': 'Analista',
  'teamwork-architect': 'Arquitecto',
  'teamwork-designer': 'Diseñador',
  'teamwork-marketer': 'Marketing',
  'teamwork-product-manager': 'Gerente de producto',
  'teamwork-ops': 'Operaciones',
  'teamwork-security': 'Seguridad',
  'teamwork-generalist': 'Generalista',
  'teamwork-engineer': 'Ingeniero',
  'teamwork-code-reviewer': 'Revisor de código',
  'teamwork-qa': 'Control de calidad',
  memory: 'Memoria del proyecto',
  decision: 'Decisión',
  rule: 'Regla',
  finding: 'Conclusión',
  noteText: 'Nota',
  noteSource: 'Fuente',
  noteAdd: 'Añadir nota',
  noteConfirm: 'Confirmar nota',
  noteEdit: 'Editar',
  noteDelete: 'Eliminar',
  noteRemove: 'Confirmar eliminación',
  noteCancel: 'Cancelar',
  noteReload: 'Recargar notas',
  noteNotice: 'Solo el chat del equipo de este proyecto recibe las notas. El historial conserva'
    + ' versiones anteriores. No incluyas secretos.',
  noteInvalid: 'Revisa la nota y la fuente por si contienen credenciales o texto no válido.',
  noteConflict: 'Las notas han cambiado. Recarga antes de guardar.',
  teamChat: 'Abrir chat del equipo',
  teamChatPending: 'El chat todavía no aparece. Vuelve a abrirlo.',
  teamSetup: 'Equipo',
  teamParallel: 'Tareas simultáneas',
  teamSave: 'Guardar equipo',
  teamReset: 'Restablecer',
  teamApproval: 'Elige especialistas. Para añadir modelos, activa la selección en los ajustes de subagentes.',
  teamPrimary: 'Principal',
  teamFallback: 'Reserva',
  teamInherit: 'Heredar',
  teamNone: 'Ninguno',
  teamPartial: 'Algunos proveedores no están disponibles.',
  teamConflict: 'El equipo cambió. Recarga antes de guardar.',
  teamLimitError: 'Introduce un entero positivo dentro del límite del servidor.',
  projectHeading: 'Preajuste para nuevos chats del proyecto',
  chooseProject: 'Elegir un proyecto',
  inheritDefault: 'Usar el predeterminado global',
  projectLoading: 'Cargando…',
  projectRetry: 'Recargar preajuste',
  projectDenied: 'No tienes acceso al preajuste de este proyecto.',
  projectUnavailable: 'No disponible',
  builtInGroup: 'Integrados', customGroup: 'Personalizados',
  sectionIntro: 'Elige las herramientas del agente y cómo trabaja. Usa el modo estándar para tareas cotidianas o el modo creador para añadir capacidades a Ocean.',

  seatHint: 'Elige el ajuste predefinido de agente para tu tarea nueva',
  headerHint: 'El ajuste predefinido de agente elegido al iniciar esta tarea',
  nav: 'Ajustes predefinidos de agente',

  setDefault: 'Usar por defecto en tareas nuevas',
  view: 'Ver configuración',

  presetStandardName: 'Modo estándar',
  presetStandardDescription:
    'Trabaja con código, archivos e información. Adecuado para la mayoría de tareas, con búsqueda, edición, comandos de terminal y otras herramientas disponibles según se necesiten.',
  presetPtcName: 'Modo PTC',
  presetPtcDescription:
    'Incluye todas las capacidades del modo estándar. Más adecuado para tareas que llaman a herramientas por lotes y luego filtran, organizan, eliminan duplicados, cuentan o resumen los resultados.',
  presetMinimalName: 'Modo mínimo',
  presetMinimalDescription:
    'El agente trabaja solo con una herramienta de terminal. Útil para probar y comparar su rendimiento básico.',
  presetTeamworkName: 'Trabajo en equipo',
  presetTeamworkDescription: 'El coordinador asigna tareas a especialistas y organiza una revisión independiente.',
  presetCordisName: 'Modo creador',
  presetCordisDescription:
    'Personaliza Ocean mediante conversación. Deja que el agente escriba plugins que añadan funciones o interfaces, o combina herramientas y prompts para crear tu propio modo.',

  inUse: 'Predet.',

  noDescription: 'Sin descripción.',
  brokenBadge: 'No se pudo cargar',

  switchRefused: 'No se pudo cambiar a {name}: {reason}',
  standardUnavailable: 'El modo estándar no está disponible. Restáuralo o elige otro modo disponible.',

  close: 'Cerrar',

  creatorDraft: 'Que el agente me ayude a crear un ajuste predefinido',
  createPlugin: 'Deje que el agente cree un complemento',
  createPluginDescription: 'Ingrese al modo Creador y cree su propio complemento Ocean',
  createPluginChecking: 'Comprobando si el modo Creador está disponible',
  createPluginUnavailable: 'Temporalmente no disponible. Vuelve a abrir este menú para volver a intentarlo.',
  createPluginMissing: 'El modo creador no está incluido en esta configuración.',

} satisfies Record<keyof typeof en, string>

/** French dictionary, checked against the English keys. */
export const fr = {
  ...guideFr,
  'teamwork-scout': 'Recherche',
  'teamwork-financier': 'Analyse financière',
  'teamwork-reviewer': 'Évaluation',
  'teamwork-analyst': 'Analyse',
  'teamwork-architect': 'Architecture',
  'teamwork-designer': 'Design',
  'teamwork-marketer': 'Marketing',
  'teamwork-product-manager': 'Gestion de produit',
  'teamwork-ops': 'Exploitation',
  'teamwork-security': 'Sécurité',
  'teamwork-generalist': 'Généraliste',
  'teamwork-engineer': 'Ingénierie',
  'teamwork-code-reviewer': 'Revue de code',
  'teamwork-qa': 'Tests',
  memory: 'Mémoire du projet',
  decision: 'Décision',
  rule: 'Règle',
  finding: 'Conclusion',
  noteText: 'Note',
  noteSource: 'Source',
  noteAdd: 'Ajouter une note',
  noteConfirm: 'Confirmer la note',
  noteEdit: 'Modifier',
  noteDelete: 'Supprimer',
  noteRemove: 'Confirmer la suppression',
  noteCancel: 'Annuler',
  noteReload: 'Recharger les notes',
  noteNotice: 'Seule la discussion d’équipe de ce projet reçoit les notes. L’historique garde les'
    + ' versions précédentes. Évitez tout secret.',
  noteInvalid: 'Vérifiez la note et la source. Retirez tout identifiant secret ou texte invalide.',
  noteConflict: 'Les notes ont changé. Rechargez avant de sauvegarder.',
  teamChat: 'Ouvrir la discussion d’équipe',
  teamChatPending: 'La discussion n’est pas encore visible. Ouvrez-la à nouveau.',
  teamSetup: 'Équipe',
  teamParallel: 'Tâches simultanées',
  teamSave: 'Enregistrer',
  teamReset: 'Réinitialiser',
  teamApproval: 'Choisissez les spécialistes. Activez la sélection des modèles dans les paramètres des sous-agents pour en ajouter.',
  teamPrimary: 'Principal',
  teamFallback: 'Secours',
  teamInherit: 'Hériter',
  teamNone: 'Aucun',
  teamPartial: 'Certains fournisseurs sont indisponibles.',
  teamConflict: 'Équipe modifiée. Rechargez avant de sauvegarder.',
  teamLimitError: 'Saisissez un entier positif dans la limite du serveur.',
  projectHeading: 'Préréglage des nouvelles discussions du projet',
  chooseProject: 'Choisir un projet',
  inheritDefault: 'Utiliser le réglage global',
  projectLoading: 'Chargement…',
  projectRetry: 'Recharger le préréglage',
  projectDenied: 'Vous ne pouvez pas lire le préréglage de ce projet.',
  projectUnavailable: 'Indisponible',
  builtInGroup: 'Intégrés', customGroup: 'Personnalisés',
  sectionIntro: 'Choisissez les outils de l’agent et sa façon de travailler. Utilisez le mode Standard pour les tâches courantes, ou le mode Créateur pour ajouter des fonctionnalités à Ocean.',

  seatHint: 'Choisir le préréglage d’agent pour votre nouvelle tâche',
  headerHint: 'Le préréglage d’agent choisi au démarrage de cette tâche',
  nav: 'Préréglages d’agent',

  setDefault: 'Définir par défaut pour les nouvelles tâches',
  view: 'Voir la configuration',

  presetStandardName: 'Mode Standard',
  presetStandardDescription:
    'Travaillez sur du code, des fichiers et des informations. Convient à la plupart des tâches, avec recherche, modification, commandes de terminal et autres outils disponibles selon les besoins.',
  presetPtcName: 'Mode PTC',
  presetPtcDescription:
    'Comprend toutes les fonctionnalités du mode Standard. Mieux adapté aux tâches qui appellent les outils par lots, puis filtrent, organisent, dédupliquent, comptent ou résument les résultats.',
  presetMinimalName: 'Mode Minimal',
  presetMinimalDescription:
    'L’agent travaille uniquement avec un outil de terminal. Utile pour tester et comparer ses performances de base.',
  presetTeamworkName: 'Travail en équipe',
  presetTeamworkDescription: 'Le coordinateur attribue les tâches aux spécialistes et organise une vérification indépendante.',
  presetCordisName: 'Mode Créateur',
  presetCordisDescription:
    'Personnalisez Ocean par la conversation. Laissez l’agent écrire des plugins qui ajoutent des fonctionnalités ou une interface, ou combiner outils et invites pour créer votre propre mode.',

  inUse: 'Par défaut',

  noDescription: 'Aucune description.',
  brokenBadge: 'Échec du chargement',

  switchRefused: 'Impossible de passer à {name} : {reason}',
  standardUnavailable: "Le mode standard n'est pas disponible. Restaurez-le ou choisissez un autre mode disponible.",

  close: 'Fermer',

  creatorDraft: 'Demander à l’agent de m’aider à créer un préréglage',
  createPlugin: "Laissez l'agent créer un plugin",
  createPluginDescription: 'Entrez en mode Créateur et créez votre propre plugin Ocean',
  createPluginChecking: 'Vérifier si le mode Créateur est disponible',
  createPluginUnavailable: 'Temporairement indisponible. Rouvrez ce menu pour réessayer',
  createPluginMissing: "Le mode Créateur n'est pas inclus dans cette configuration",

} satisfies Record<keyof typeof en, string>

/** German dictionary, checked against the English keys. */
export const de = {
  ...guideDe,
  'teamwork-scout': 'Recherche',
  'teamwork-financier': 'Finanzanalyse',
  'teamwork-reviewer': 'Prüfung',
  'teamwork-analyst': 'Analyse',
  'teamwork-architect': 'Architektur',
  'teamwork-designer': 'Design',
  'teamwork-marketer': 'Marketing',
  'teamwork-product-manager': 'Produktmanagement',
  'teamwork-ops': 'Betrieb',
  'teamwork-security': 'Sicherheit',
  'teamwork-generalist': 'Generalist',
  'teamwork-engineer': 'Entwicklung',
  'teamwork-code-reviewer': 'Codeprüfung',
  'teamwork-qa': 'Qualitätssicherung',
  memory: 'Projektwissen',
  decision: 'Entscheidung',
  rule: 'Regel',
  finding: 'Erkenntnis',
  noteText: 'Notiz',
  noteSource: 'Quelle',
  noteAdd: 'Notiz hinzufügen',
  noteConfirm: 'Notiz bestätigen',
  noteEdit: 'Bearbeiten',
  noteDelete: 'Löschen',
  noteRemove: 'Löschen bestätigen',
  noteCancel: 'Abbrechen',
  noteReload: 'Neu laden',
  noteNotice: 'Nur der Teamchat dieses Projekts erhält die Notizen. Alte Versionen bleiben im'
    + ' Verlauf. Keine Geheimnisse eingeben.',
  noteInvalid: 'Prüfen Sie Notiz und Quelle auf Zugangsdaten oder ungültigen Text.',
  noteConflict: 'Notizen wurden geändert. Vor dem Speichern neu laden.',
  teamChat: 'Teamchat öffnen',
  teamChatPending: 'Der Teamchat ist noch nicht sichtbar. Öffne ihn erneut.',
  teamSetup: 'Team einrichten',
  teamParallel: 'Parallele Aufgaben',
  teamSave: 'Speichern',
  teamReset: 'Zurücksetzen',
  teamApproval: 'Fachkräfte auswählen. Für weitere Modelle die Modellauswahl in den Subagenten-Einstellungen aktivieren.',
  teamPrimary: 'Primär',
  teamFallback: 'Ersatz',
  teamInherit: 'Vererben',
  teamNone: 'Keins',
  teamPartial: 'Einige Anbieter sind nicht verfügbar.',
  teamConflict: 'Team geändert. Vor dem Speichern neu laden.',
  teamLimitError: 'Positive ganze Zahl innerhalb des Host-Limits eingeben.',
  projectHeading: 'Voreinstellung für neue Projektchats',
  chooseProject: 'Projekt auswählen',
  inheritDefault: 'Globalen Standard verwenden',
  projectLoading: 'Wird geladen…',
  projectRetry: 'Voreinstellung neu laden',
  projectDenied: 'Kein Zugriff auf die Voreinstellung dieses Projekts.',
  projectUnavailable: 'Nicht verfügbar',
  builtInGroup: 'Integriert', customGroup: 'Benutzerdefiniert',
  sectionIntro: 'Wähle die Werkzeuge des Agenten und seine Arbeitsweise. Verwende den Standard-Modus für alltägliche Aufgaben oder den Creator-Modus, um Ocean um Funktionen zu erweitern.',

  seatHint: 'Wähle die Agent-Voreinstellung für deine neue Aufgabe',
  headerHint: 'Die beim Start dieser Aufgabe gewählte Agent-Voreinstellung',
  nav: 'Agent-Voreinstellungen',

  setDefault: 'Als Standard für neue Aufgaben festlegen',
  view: 'Konfiguration anzeigen',

  presetStandardName: 'Standard-Modus',
  presetStandardDescription:
    'Arbeite mit Code, Dateien und Informationen. Für die meisten Aufgaben geeignet, mit Suche, Bearbeitung, Terminalbefehlen und weiteren Werkzeugen nach Bedarf.',
  presetPtcName: 'PTC-Modus',
  presetPtcDescription:
    'Enthält alle Funktionen des Standard-Modus. Besser für Aufgaben geeignet, die Werkzeuge stapelweise aufrufen und die Ergebnisse anschließend filtern, ordnen, deduplizieren, zählen oder zusammenfassen.',
  presetMinimalName: 'Minimal-Modus',
  presetMinimalDescription:
    'Der Agent arbeitet ausschließlich mit einem Terminalwerkzeug. Nützlich zum Testen und Vergleichen seiner grundlegenden Leistung.',
  presetTeamworkName: 'Teamarbeit',
  presetTeamworkDescription: 'Der Koordinator verteilt Aufgaben an Fachleute und organisiert eine unabhängige Prüfung.',
  presetCordisName: 'Creator-Modus',
  presetCordisDescription:
    'Passe Ocean im Gespräch an. Lass den Agenten Plugins schreiben, die Funktionen oder Benutzeroberflächen hinzufügen, oder Werkzeuge und Prompts zu deinem eigenen Modus kombinieren.',

  inUse: 'Vorgabe',

  noDescription: 'Keine Beschreibung.',
  brokenBadge: 'Laden fehlgeschlagen',

  switchRefused: 'Wechsel zu {name} nicht möglich: {reason}',
  standardUnavailable: 'Der Standardmodus ist nicht verfügbar. Stellen Sie es wieder her oder wählen Sie einen anderen verfügbaren Modus.',

  close: 'Schließen',

  creatorDraft: 'Der Agent soll mir beim Erstellen einer Voreinstellung helfen',
  createPlugin: 'Lassen Sie den Agenten ein Plugin erstellen',
  createPluginDescription: 'Wechseln Sie in den Erstellermodus und erstellen Sie Ihr eigenes Ocean-Plugin',
  createPluginChecking: 'Prüfen, ob der Creator-Modus verfügbar ist',
  createPluginUnavailable: 'Vorübergehend nicht verfügbar. Öffnen Sie dieses Menü erneut, um es erneut zu versuchen',
  createPluginMissing: 'Der Creator-Modus ist in dieser Konfiguration nicht enthalten',

} satisfies Record<keyof typeof en, string>

/** Russian dictionary, checked against the English keys. */
export const ru = {
  ...guideRu,
  'teamwork-scout': 'Скаут',
  'teamwork-financier': 'Финансист',
  'teamwork-reviewer': 'Рецензент',
  'teamwork-analyst': 'Аналитик',
  'teamwork-architect': 'Архитектор',
  'teamwork-designer': 'Дизайнер',
  'teamwork-marketer': 'Маркетолог',
  'teamwork-product-manager': 'Продуктовый менеджер',
  'teamwork-ops': 'Эксплуатация',
  'teamwork-security': 'Безопасность',
  'teamwork-generalist': 'Универсал',
  'teamwork-engineer': 'Инженер',
  'teamwork-code-reviewer': 'Рецензент кода',
  'teamwork-qa': 'Тестировщик',
  memory: 'Память проекта',
  decision: 'Решение',
  rule: 'Правило',
  finding: 'Вывод',
  noteText: 'Запись',
  noteSource: 'Источник',
  noteAdd: 'Добавить запись',
  noteConfirm: 'Подтвердить запись',
  noteEdit: 'Изменить',
  noteDelete: 'Удалить',
  noteRemove: 'Подтвердить удаление',
  noteCancel: 'Отмена',
  noteReload: 'Обновить записи',
  noteNotice: 'Записи получает только чат команды этого проекта. Старые версии остаются в истории. Не вводите секреты.',
  noteInvalid: 'Проверьте текст и источник. Уберите секреты и недопустимые символы.',
  noteConflict: 'Записи изменились. Обновите список перед сохранением.',
  teamChat: 'Открыть чат команды',
  teamChatPending: 'Чат команды ещё не появился в списке. Откройте его повторно.',
  teamSetup: 'Состав команды',
  teamParallel: 'Одновременные поручения',
  teamSave: 'Сохранить состав',
  teamReset: 'Сбросить настройки',
  teamApproval: 'Отметьте специалистов. Чтобы добавить модели, разрешите их выбор в настройках субагентов.',
  teamPrimary: 'Основная',
  teamFallback: 'Резервная',
  teamInherit: 'Наследовать',
  teamNone: 'Нет',
  teamPartial: 'Часть провайдеров недоступна.',
  teamConflict: 'Состав команды изменился. Загрузите настройки заново.',
  teamLimitError: 'Введите целое положительное число в пределах лимита хоста.',
  projectHeading: 'Пресет для новых чатов проекта',
  chooseProject: 'Выбрать проект',
  inheritDefault: 'Общий пресет по умолчанию',
  projectLoading: 'Загрузка пресета…',
  projectRetry: 'Загрузить пресет заново',
  projectDenied: 'Нет доступа к пресету проекта.',
  projectUnavailable: 'Недоступен',
  builtInGroup: 'Встроенные', customGroup: 'Пользовательские',
  sectionIntro: 'Выберите инструменты агента и способ его работы. Для повседневных задач используйте стандартный режим, а для расширения Ocean — режим создания.',

  seatHint: 'Выберите пресет агента для новой задачи',
  headerHint: 'Пресет агента, выбранный при запуске этой задачи',
  nav: 'Пресеты агента',

  setDefault: 'По умолчанию для новых задач',
  view: 'Посмотреть конфигурацию',

  presetStandardName: 'Стандартный режим',
  presetStandardDescription:
    'Работа с кодом, файлами и информацией. Подходит для большинства задач: поиск, редактирование, команды терминала и другие инструменты доступны по мере необходимости.',
  presetPtcName: 'Режим PTC',
  presetPtcDescription:
    'Все возможности стандартного режима. Лучше подходит для задач с пакетным вызовом инструментов и последующей фильтрацией, упорядочиванием, удалением дубликатов, подсчётом или обобщением результатов.',
  presetMinimalName: 'Минимальный режим',
  presetMinimalDescription:
    'Агент работает только с инструментом терминала. Полезно для проверки и сравнения его базовых возможностей.',
  presetTeamworkName: 'Командная работа',
  presetTeamworkDescription: 'Координатор распределяет задачи между специалистами и организует независимую проверку результатов.',
  presetCordisName: 'Режим создания',
  presetCordisDescription:
    'Настраивайте Ocean через диалог. Поручите агенту написать плагины с новыми функциями или интерфейсом либо объединить инструменты и промпты в собственный режим.',

  inUse: 'По умолч.',

  noDescription: 'Нет описания.',
  brokenBadge: 'Не удалось загрузить',

  switchRefused: 'Не удалось переключиться на {name}: {reason}',
  standardUnavailable: 'Стандартный режим недоступен. Восстановите его или выберите другой доступный режим.',

  close: 'Закрыть',

  creatorDraft: 'Пусть агент поможет создать пресет',
  createPlugin: 'Позвольте агенту создать плагин',
  createPluginDescription: 'Войдите в режим Creator и создайте свой собственный плагин Ocean.',
  createPluginChecking: 'Проверка доступности режима Creator',
  createPluginUnavailable: 'Временно недоступен. Откройте это меню еще раз, чтобы повторить попытку.',
  createPluginMissing: 'Режим Creator не включен в эту конфигурацию.',

} satisfies Record<keyof typeof en, string>

/** Portuguese dictionary, checked against the English keys. */
export const pt = {
  ...guidePt,
  'teamwork-scout': 'Pesquisador',
  'teamwork-financier': 'Analista financeiro',
  'teamwork-reviewer': 'Revisor',
  'teamwork-analyst': 'Analista',
  'teamwork-architect': 'Arquiteto',
  'teamwork-designer': 'Designer',
  'teamwork-marketer': 'Marketing',
  'teamwork-product-manager': 'Gerente de produto',
  'teamwork-ops': 'Operações',
  'teamwork-security': 'Segurança',
  'teamwork-generalist': 'Generalista',
  'teamwork-engineer': 'Engenheiro',
  'teamwork-code-reviewer': 'Revisor de código',
  'teamwork-qa': 'Testador',
  memory: 'Memória do projeto',
  decision: 'Decisão',
  rule: 'Regra',
  finding: 'Conclusão',
  noteText: 'Nota',
  noteSource: 'Fonte',
  noteAdd: 'Adicionar nota',
  noteConfirm: 'Confirmar nota',
  noteEdit: 'Editar',
  noteDelete: 'Excluir',
  noteRemove: 'Confirmar exclusão',
  noteCancel: 'Cancelar',
  noteReload: 'Recarregar notas',
  noteNotice: 'Somente o chat da equipe deste projeto recebe as notas. O histórico mantém versões'
    + ' antigas. Não insira segredos.',
  noteInvalid: 'Verifique se a nota e a fonte contêm credenciais ou texto inválido.',
  noteConflict: 'As notas mudaram. Recarregue antes de salvar.',
  teamChat: 'Abrir chat da equipe',
  teamChatPending: 'O chat ainda não está visível. Abra-o novamente.',
  teamSetup: 'Equipe',
  teamParallel: 'Tarefas simultâneas',
  teamSave: 'Salvar equipe',
  teamReset: 'Redefinir',
  teamApproval: 'Escolha especialistas. Para adicionar modelos, ative a seleção nas configurações de subagentes.',
  teamPrimary: 'Principal',
  teamFallback: 'Reserva',
  teamInherit: 'Herdar',
  teamNone: 'Nenhum',
  teamPartial: 'Alguns provedores estão indisponíveis.',
  teamConflict: 'A equipe mudou. Recarregue antes de salvar.',
  teamLimitError: 'Informe um inteiro positivo dentro do limite do servidor.',
  projectHeading: 'Predefinição para novas conversas do projeto',
  chooseProject: 'Escolher um projeto',
  inheritDefault: 'Usar padrão global',
  projectLoading: 'Carregando…',
  projectRetry: 'Recarregar predefinição',
  projectDenied: 'Sem acesso à predefinição deste projeto.',
  projectUnavailable: 'Indisponível',
  builtInGroup: 'Integradas', customGroup: 'Personalizadas',
  sectionIntro: 'Escolha as ferramentas do agente e como ele trabalha. Use o modo padrão para tarefas cotidianas ou o modo criador para adicionar capacidades ao Ocean.',

  seatHint: 'Escolha a predefinição de agente para sua nova tarefa',
  headerHint: 'A predefinição de agente escolhida quando esta tarefa começou',
  nav: 'Predefinições de agente',

  setDefault: 'Definir como padrão para novas tarefas',
  view: 'Ver configuração',

  presetStandardName: 'Modo padrão',
  presetStandardDescription:
    'Trabalhe com código, arquivos e informações. Adequado para a maioria das tarefas, com pesquisa, edição, comandos de terminal e outras ferramentas disponíveis conforme necessário.',
  presetPtcName: 'Modo PTC',
  presetPtcDescription:
    'Inclui todas as capacidades do modo padrão. Mais adequado para tarefas que chamam ferramentas em lote e depois filtram, organizam, removem duplicatas, contam ou resumem os resultados.',
  presetMinimalName: 'Modo mínimo',
  presetMinimalDescription:
    'O agente trabalha usando apenas uma ferramenta de terminal. Útil para testar e comparar seu desempenho básico.',
  presetTeamworkName: 'Trabalho em equipe',
  presetTeamworkDescription: 'O coordenador distribui tarefas entre especialistas e organiza uma revisão independente.',
  presetCordisName: 'Modo criador',
  presetCordisDescription:
    'Personalize o Ocean por conversa. Deixe o agente escrever plugins que adicionem recursos ou interfaces, ou combine ferramentas e prompts para criar seu próprio modo.',

  inUse: 'Padrão',

  noDescription: 'Sem descrição.',
  brokenBadge: 'Falha ao carregar',

  switchRefused: 'Não foi possível mudar para {name}: {reason}',
  standardUnavailable: 'O modo padrão não está disponível. Restaure-o ou escolha outro modo disponível.',

  close: 'Fechar',

  creatorDraft: 'Deixar o agente me ajudar a criar uma predefinição',
  createPlugin: 'Deixe o agente criar um plugin',
  createPluginDescription: 'Entre no modo Criador e crie seu próprio plug-in Ocean',
  createPluginChecking: 'Verificando se o modo Criador está disponível',
  createPluginUnavailable: 'Temporariamente indisponível. Reabra este menu para tentar novamente',
  createPluginMissing: 'O modo criador não está incluído nesta configuração',

} satisfies Record<keyof typeof en, string>
