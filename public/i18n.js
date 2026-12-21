const DICTIONARIES = {
  en: {
    usageWeek: 'week', usageDays: '{n} days', usageFree: '{n}% left', usageResets: 'Renews {when}',
    usageRenewed: 'This window has renewed; the new number shows after the next use.',
    usageSeen: 'Updated {when}', usageStale: 'Old number, from {when}',
    runAgent: 'Run an agent', folderLabel: 'Project folder', promptHint: 'What should the agent find out or review?',
    runNote: 'Read-only: the agent can read and search files, and nothing else. Each run uses the plan of the chosen provider.',
    providerLabel: 'Run with', agentDefault: 'Default model', note_confined: 'Reads only inside the chosen folder.',
    note_open: 'Cannot change anything, but can read files outside the chosen folder.',
    reason_missing: 'not found on this computer',
    seeAll: 'See all', zoomIn: 'Zoom in', zoomOut: 'Zoom out', noAbout: 'No README to describe it',
    project_working: 'Working', project_waiting: 'Waiting for you', project_parked: 'Stopped',
    count_working: 'working', count_waiting: 'waiting for you', count_parked: 'finished or idle',
    showFinished: 'Show {n} finished', hideFinished: 'Hide finished',
    runsTitle: 'Runs', run_running: 'Running', run_done: 'Done', run_failed: 'Failed', run_stopped: 'Stopped', estimatedUse: 'Estimated cost',
    origin: 'Source', originAuto: 'Detect automatically',
    origin_ai: 'My AI agent', origin_script: 'My script', origin_app: 'Program', origin_windows: 'Windows',
    originFilter_all: 'All', originFilter_ai: 'My AI agents', originFilter_script: 'My scripts', originFilter_app: 'Programs', originFilter_windows: 'Windows',
    tabTasks: 'Scheduled tasks', tabAgents: 'Agents', you: 'You', from: 'from', returnedTo: 'returned to', waitingFor: 'waiting for',
    agentsEmpty: 'No agent activity in the last few hours. Start a Claude Code or Antigravity session and it shows up here.',
    activeOnly: 'Only agents working now', agentsHint: 'Click to zoom in, drag to move, Esc to see all',
    a_reading: 'Reading', a_writing: 'Writing', a_running: 'Running a command', a_searching: 'Searching', a_web: 'Browsing',
    a_delegating: 'Delegating', a_thinking: 'Thinking', a_planning: 'Planning', a_skill: 'Using a skill', a_mcp: 'Using a connector',
    a_asking: 'Asking you', a_waiting: 'Waiting for you', a_done: 'Done', a_idle: 'Idle', a_working: 'Working',
    provider: 'Engine', model: 'Model', tools: 'Tools', tokens: 'Tokens', tokensIn: 'in', tokensOutShort: 'out', tokensOut: 'Output tokens', task: 'Task',
    agentType: 'Agent', doingNow: 'Now', duration: 'Duration', settings: 'Settings', none: 'None',
    modelNote: 'Changes the agent file. Applies the next time this agent is started.',
    noDefinition: 'This agent has no editable definition file.', allowedTools: 'Allowed tools', lastActions: 'Latest actions',
    modelSaved: 'Model saved',
    tabFlows: 'Workflows', flowHint: 'Chains of agents: each step passes its answer to the next. Runs on demand or on a schedule.', flowNew: 'New workflow',
    flowUnavailable: 'Claude Code was not found, so workflows cannot run.', flowEmptyTitle: 'No workflows yet',
    flowEmptyText: 'Pick the agents, say who passes its answer to whom, and set a time. Everything runs read-only.',
    flowNewTitle: 'New workflow', flowEditTitle: 'Edit workflow', flowName: 'Name', flowNamePlaceholder: 'Weekly review',
    flowSteps: 'Steps', flowStepsNote: 'Each step is one agent doing one job. Choose which earlier steps hand it their answer: steps with nothing to wait for run side by side.',
    flowAddStep: 'Add step', flowRemoveStep: 'Remove step', flowStepName: 'Step name (optional)', flowAgent: 'Agent', flowInstruction: 'What this step must do',
    flowInstructionHint: 'Describe the job. The answers of the steps it receives are attached automatically.', flowReceivesFrom: 'Receives the answer of',
    flowFirstStep: 'Nothing: this step starts the workflow.', flowSchedules: 'Schedule', flowSchedulesNote: 'Runs by itself while Workflow Deck is open. A time missed while it was closed is skipped, never run late.',
    flowReadOnlyNote: 'Read-only: every step can read and search files, and nothing else. Each step spends the plan of the chosen model.',
    flowReceives: 'Receives from: {from}', flowStarts: 'Starts the workflow', flowDetails: 'Details', flowNeverRun: 'Never run', flowBySchedule: 'by schedule', flowByHand: 'by hand',
    flowManualOnly: 'Only when started by hand', flowSchedule: 'Schedule', flowNext: 'Next run', flowLast: 'Last run', flowScheduleSwitch: 'Turns the schedule on or off',
    flowConfirmRemove: 'Remove the workflow "{name}"? Its history stays on the disk.', flowRunDetails: 'Run', flowReport: 'Report saved at', flowCost: 'Estimated cost',
    flowStarted: 'Started', flowCopy: 'Copy answer', flowCopied: 'Copied', flowNoAnswer: 'The agent finished without an answer.',
    stepState_idle: 'Not run yet', stepState_pending: 'Waiting', stepState_running: 'Working', stepState_done: 'Done', stepState_failed: 'Failed', stepState_skipped: 'Skipped', stepState_stopped: 'Stopped',
    agentTerminal: 'Open agent terminal', termTasks: 'Tasks', termEmpty: 'Nothing recorded yet.', termStarting: 'Starting…',
    termInput: 'Send a command to this agent', termHint: 'Enter sends · Shift+Enter breaks the line', termSend: 'Send', termMain: 'Go to the main session',
    termSubagent: 'A subagent only takes orders from the session that called it.', termOnlyClaude: 'Commands work with Claude sessions only.',
    termReadOnly: 'Read-only: it can read and search, not change files or run programs. Sent to a session opened elsewhere, the command goes to a copy of it, which rereads the whole conversation and spends your plan.',
    terminal: 'Terminal', openTerminal: 'Open terminal', continueInTerminal: 'Continue in PowerShell',
    continueNote: 'Opens a real terminal window. If the session is still working, you get a copy of it, so the two never write over each other.',
    terminalNote: 'Opens a real terminal window in the project folder.', terminalOpened: 'Terminal opened', demoNothingOpened: 'Demo: nothing was opened',
    canUse: 'What it may use', changeSetup: 'Change tools and skills', usedTools: 'Tools used', usedSkills: 'Skills used',
    allTools: 'all of them', noneFixed: 'none loaded in advance', noDescription: 'No description available',
    mainSessionSetup: 'A main session has no agent file: it uses whatever Claude Code has. To change it now, continue the conversation in the terminal.',
    setupTitle: 'Tools and skills of {name}', setupNote: 'Saved in the agent file and applied the next time it is started. The original is kept as .md.bak.',
    allToolsDefault: 'Every tool (default)', setupSaved: 'Tools and skills saved', searchSetup: 'Search by name or by what it does',
    pickOne: 'Choose at least one item in {group}, or allow every tool', pickMax: 'Up to {n} at once',
    chooseSkills: 'Choose skills', runSkillsNote: 'The instructions of the chosen skills are handed to the agent. The run stays read-only.',
    whatRuns: 'What it runs', program: 'Program', arguments: 'Arguments', startIn: 'Start in folder', commandSaved: 'Command saved',
    confirmCommand: 'Change what “{name}” runs to: {command} ? A copy of the current command is kept.',
    project_scheduled: 'Scheduled', count_scheduled: 'scheduled',
    search: 'Search workflows… (press /)', next24h: 'Next 24 hours', workflows: 'Workflows',
    live: 'Live', reconnecting: 'Reconnecting…', demo: 'Demo data',
    all: 'All', running: 'Running', scheduled: 'Scheduled', ready: 'Idle', disabled: 'Disabled', attention: 'Failed',
    pill_running: 'Running', pill_scheduled: 'Scheduled', pill_ready: 'Idle', pill_disabled: 'Disabled',
    statRunning: 'Running now', statScheduled: 'Scheduled', statAttention: 'Failed last run', statDisabled: 'Disabled',
    allFolders: 'All folders', rootFolder: 'Root',
    colStatus: 'Status', colName: 'Workflow', colSchedule: 'Schedule', colNext: 'Next run', colLast: 'Last run',
    nextUp: 'Next up: {name} {when}', nothingUpcoming: 'Nothing scheduled in the next 24 hours.',
    empty: 'No workflows match your filters.', noScheduler: 'Scheduled tasks are only available on Windows. The Agents tab works on this computer.', loading: 'Loading workflows…',
    run: 'Run now', stop: 'Stop', edit: 'Edit', enable: 'Enable', disable: 'Disable', close: 'Close',
    cancel: 'Cancel', save: 'Save', remove: 'Remove', addSchedule: 'Add schedule', confirm: 'Confirm',
    confirmRun: 'Run “{name}” now?', confirmStop: 'Stop “{name}”? Work in progress may be lost.',
    confirmDisable: 'Disable “{name}”? It will not run until you enable it again.',
    confirmRemove: 'Remove this schedule from “{name}”?',
    done: 'Done', saved: 'Schedule saved', readOnly: 'System task: read-only',
    description: 'Description', command: 'Command', schedules: 'Schedules', noSchedules: 'No schedules. This workflow only runs manually.',
    never: 'Never run', ok: 'Succeeded', failed: 'Failed', unknownResult: 'No result', code: 'code {code}',
    runningFor: 'running for', paused: 'off',
    kind: 'Repeats', time: 'Time', date: 'Date', weekdays: 'Days', everyDays: 'Every (days)', everyMinutes: 'Every (minutes)',
    daily: 'Daily', weekly: 'Weekly', once: 'Once', interval: 'Interval',
    sDaily: 'Daily at {time}', sDailyN: 'Every {n} days at {time}', sWeekly: '{days} at {time}', sOnce: 'Once, {date} at {time}',
    sInterval: 'Every {every} from {time}', sRepeat: ', repeats every {every}',
    sLogon: 'At sign-in', sBoot: 'At startup', sIdle: 'When idle', sEvent: 'On a system event', sRegistration: 'When registered',
    sMonthly: 'Monthly', sSession: 'On lock or unlock', sOther: 'Custom trigger', sNone: 'Manual only', sMore: '+{n} more',
    Mon: 'Mon', Tue: 'Tue', Wed: 'Wed', Thu: 'Thu', Fri: 'Fri', Sat: 'Sat', Sun: 'Sun',
    tomorrow: 'Tomorrow', sourceError: 'Could not read workflows: {error}', offline: 'Server is offline. Retrying…',
  },
  pt: {
    usageWeek: 'semana', usageDays: '{n} dias', usageFree: '{n}% livre', usageResets: 'Renova {when}',
    usageRenewed: 'Este limite já renovou; o número novo aparece depois do próximo uso.',
    usageSeen: 'Atualizado {when}', usageStale: 'Número antigo, de {when}',
    runAgent: 'Rodar um agente', folderLabel: 'Pasta do projeto', promptHint: 'O que o agente deve descobrir ou revisar?',
    runNote: 'Só leitura: o agente lê e pesquisa arquivos, e nada mais. Cada rodada gasta o uso do plano escolhido.',
    providerLabel: 'Rodar com', agentDefault: 'Modelo padrão', note_confined: 'Lê somente dentro da pasta escolhida.',
    note_open: 'Não altera nada, mas consegue ler arquivos fora da pasta escolhida.',
    reason_missing: 'não encontrado neste computador',
    seeAll: 'Ver tudo', zoomIn: 'Aproximar', zoomOut: 'Afastar', noAbout: 'Sem README que descreva',
    project_working: 'Trabalhando', project_waiting: 'Parado, esperando você', project_parked: 'Parado',
    count_working: 'trabalhando', count_waiting: 'esperando você', count_parked: 'sem atividade',
    showFinished: 'Mostrar {n} que terminaram', hideFinished: 'Esconder os que terminaram',
    runsTitle: 'Rodadas', run_running: 'Rodando', run_done: 'Pronto', run_failed: 'Falhou', run_stopped: 'Parado', estimatedUse: 'Custo estimado',
    origin: 'Origem', originAuto: 'Detectar sozinho',
    origin_ai: 'Meu agente de IA', origin_script: 'Meu script', origin_app: 'Programa', origin_windows: 'Windows',
    originFilter_all: 'Todos', originFilter_ai: 'Meus agentes de IA', originFilter_script: 'Meus scripts', originFilter_app: 'Programas', originFilter_windows: 'Windows',
    tabTasks: 'Agendados', tabAgents: 'Agentes', you: 'Você', from: 'de', returnedTo: 'devolveu para', waitingFor: 'esperando',
    agentsEmpty: 'Nenhum agente trabalhou nas últimas horas. Abra uma sessão do Claude Code ou do Antigravity e ela aparece aqui.',
    activeOnly: 'Só quem está trabalhando agora', agentsHint: 'Clique para aproximar, arraste para mover, Esc para ver tudo',
    a_reading: 'Lendo', a_writing: 'Escrevendo', a_running: 'Rodando comando', a_searching: 'Procurando', a_web: 'Navegando',
    a_delegating: 'Delegando', a_thinking: 'Pensando', a_planning: 'Planejando', a_skill: 'Usando skill', a_mcp: 'Usando conector',
    a_asking: 'Perguntando', a_waiting: 'Esperando você', a_done: 'Terminou', a_idle: 'Parado', a_working: 'Trabalhando',
    provider: 'Motor', model: 'Modelo', tools: 'Ferramentas', tokens: 'Tokens', tokensIn: 'entrada', tokensOutShort: 'saída', tokensOut: 'Tokens de saída', task: 'Tarefa',
    agentType: 'Agente', doingNow: 'Agora', duration: 'Duração', settings: 'Configurações', none: 'Nenhum',
    modelNote: 'Altera o arquivo do agente. Vale na próxima vez que ele for chamado.',
    noDefinition: 'Este agente não tem arquivo de definição editável.', allowedTools: 'Ferramentas permitidas', lastActions: 'Últimas ações',
    modelSaved: 'Modelo salvo',
    tabFlows: 'Fluxos', flowHint: 'Cadeias de agentes: cada passo entrega a resposta ao próximo. Rodam na hora ou em horário marcado.', flowNew: 'Novo fluxo',
    flowUnavailable: 'O Claude Code não foi encontrado, então os fluxos não podem rodar.', flowEmptyTitle: 'Nenhum fluxo ainda',
    flowEmptyText: 'Escolha os agentes, diga quem passa a resposta a quem e marque um horário. Tudo roda só com leitura.',
    flowNewTitle: 'Novo fluxo', flowEditTitle: 'Editar fluxo', flowName: 'Nome', flowNamePlaceholder: 'Revisão semanal',
    flowSteps: 'Passos', flowStepsNote: 'Cada passo é um agente fazendo um trabalho. Escolha quais passos anteriores entregam a resposta a ele: passos sem nada a esperar rodam lado a lado.',
    flowAddStep: 'Adicionar passo', flowRemoveStep: 'Remover passo', flowStepName: 'Nome do passo (opcional)', flowAgent: 'Agente', flowInstruction: 'O que este passo deve fazer',
    flowInstructionHint: 'Descreva o trabalho. As respostas dos passos que ele recebe são anexadas sozinhas.', flowReceivesFrom: 'Recebe a resposta de',
    flowFirstStep: 'Nenhum: este passo começa o fluxo.', flowSchedules: 'Horário', flowSchedulesNote: 'Roda sozinho enquanto o Workflow Deck estiver aberto. Um horário perdido com ele fechado é pulado, nunca rodado atrasado.',
    flowReadOnlyNote: 'Só leitura: cada passo lê e pesquisa arquivos, e nada mais. Cada passo gasta o plano do modelo escolhido.',
    flowReceives: 'Recebe de: {from}', flowStarts: 'Começa o fluxo', flowDetails: 'Detalhes', flowNeverRun: 'Nunca rodou', flowBySchedule: 'no horário', flowByHand: 'na mão',
    flowManualOnly: 'Só quando iniciado na mão', flowSchedule: 'Horário', flowNext: 'Próxima rodada', flowLast: 'Última rodada', flowScheduleSwitch: 'Liga ou desliga o horário',
    flowConfirmRemove: 'Remover o fluxo "{name}"? O histórico continua no disco.', flowRunDetails: 'Rodada', flowReport: 'Relatório salvo em', flowCost: 'Custo estimado',
    flowStarted: 'Início', flowCopy: 'Copiar resposta', flowCopied: 'Copiado', flowNoAnswer: 'O agente terminou sem resposta.',
    stepState_idle: 'Ainda não rodou', stepState_pending: 'Esperando', stepState_running: 'Trabalhando', stepState_done: 'Pronto', stepState_failed: 'Falhou', stepState_skipped: 'Pulado', stepState_stopped: 'Parado',
    agentTerminal: 'Abrir terminal do agente', termTasks: 'Tarefas', termEmpty: 'Nada registrado ainda.', termStarting: 'Começando…',
    termInput: 'Mande um comando para este agente', termHint: 'Enter envia · Shift+Enter quebra a linha', termSend: 'Enviar', termMain: 'Ir para a sessão principal',
    termSubagent: 'Um subagente só recebe ordens da sessão que o chamou.', termOnlyClaude: 'Comandos funcionam só com sessões do Claude.',
    termReadOnly: 'Só leitura: ele lê e pesquisa, mas não altera arquivos nem roda programas. Numa sessão aberta em outro lugar, o comando vai para uma cópia dela, que relê a conversa inteira e gasta o seu plano.',
    terminal: 'Terminal', openTerminal: 'Abrir terminal', continueInTerminal: 'Continuar no PowerShell',
    continueNote: 'Abre uma janela de terminal de verdade. Se a sessão ainda estiver trabalhando, abre uma cópia dela, para uma não escrever por cima da outra.',
    terminalNote: 'Abre uma janela de terminal de verdade na pasta do projeto.', terminalOpened: 'Terminal aberto', demoNothingOpened: 'Demonstração: nada foi aberto',
    canUse: 'O que ele pode usar', changeSetup: 'Alterar ferramentas e skills', usedTools: 'Ferramentas usadas', usedSkills: 'Skills usadas',
    allTools: 'todas', noneFixed: 'nenhuma carregada de antemão', noDescription: 'Sem descrição',
    mainSessionSetup: 'A sessão principal não tem arquivo de agente: usa tudo que o Claude Code tem. Para mudar agora, continue a conversa no terminal.',
    setupTitle: 'Ferramentas e skills de {name}', setupNote: 'Grava no arquivo do agente e vale na próxima vez que ele for chamado. O original fica em .md.bak.',
    allToolsDefault: 'Todas as ferramentas (padrão)', setupSaved: 'Ferramentas e skills salvas', searchSetup: 'Buscar pelo nome ou pelo que faz',
    pickOne: 'Escolha pelo menos um item em {group}, ou libere todas', pickMax: 'No máximo {n} de uma vez',
    chooseSkills: 'Escolher skills', runSkillsNote: 'As instruções das skills escolhidas vão junto para o agente. A rodada continua só leitura.',
    whatRuns: 'O que ele executa', program: 'Programa', arguments: 'Argumentos', startIn: 'Iniciar na pasta', commandSaved: 'Comando salvo',
    confirmCommand: 'Mudar o que “{name}” executa para: {command} ? Uma cópia do comando atual fica guardada.',
    project_scheduled: 'Programado', count_scheduled: 'programados',
    search: 'Buscar fluxos… (tecla /)', next24h: 'Próximas 24 horas', workflows: 'Fluxos de trabalho',
    live: 'Ao vivo', reconnecting: 'Reconectando…', demo: 'Dados de demonstração',
    all: 'Todos', running: 'Rodando', scheduled: 'Programados', ready: 'Parado', disabled: 'Desativados', attention: 'Falharam',
    pill_running: 'Rodando', pill_scheduled: 'Programado', pill_ready: 'Parado', pill_disabled: 'Desativado',
    statRunning: 'Rodando agora', statScheduled: 'Programados', statAttention: 'Falharam na última vez', statDisabled: 'Desativados',
    allFolders: 'Todas as pastas', rootFolder: 'Raiz',
    colStatus: 'Situação', colName: 'Fluxo', colSchedule: 'Programação', colNext: 'Próxima execução', colLast: 'Última execução',
    nextUp: 'A seguir: {name} {when}', nothingUpcoming: 'Nada programado nas próximas 24 horas.',
    empty: 'Nenhum fluxo corresponde aos filtros.', noScheduler: 'Tarefas agendadas só existem no Windows. A aba Agentes funciona neste computador.', loading: 'Carregando fluxos…',
    run: 'Rodar agora', stop: 'Parar', edit: 'Editar', enable: 'Ativar', disable: 'Desativar', close: 'Fechar',
    cancel: 'Cancelar', save: 'Salvar', remove: 'Remover', addSchedule: 'Adicionar horário', confirm: 'Confirmar',
    confirmRun: 'Rodar “{name}” agora?', confirmStop: 'Parar “{name}”? O trabalho em andamento pode ser perdido.',
    confirmDisable: 'Desativar “{name}”? Não vai rodar até ser ativado de novo.',
    confirmRemove: 'Remover este horário de “{name}”?',
    done: 'Feito', saved: 'Programação salva', readOnly: 'Tarefa do sistema: somente leitura',
    description: 'Descrição', command: 'Comando', schedules: 'Horários', noSchedules: 'Sem horários. Este fluxo só roda manualmente.',
    never: 'Nunca rodou', ok: 'Sucesso', failed: 'Falhou', unknownResult: 'Sem resultado', code: 'código {code}',
    runningFor: 'rodando há', paused: 'desligado',
    kind: 'Repetição', time: 'Hora', date: 'Data', weekdays: 'Dias', everyDays: 'A cada (dias)', everyMinutes: 'A cada (minutos)',
    daily: 'Diário', weekly: 'Semanal', once: 'Uma vez', interval: 'Intervalo',
    sDaily: 'Todo dia às {time}', sDailyN: 'A cada {n} dias às {time}', sWeekly: '{days} às {time}', sOnce: 'Uma vez, {date} às {time}',
    sInterval: 'A cada {every} desde {time}', sRepeat: ', repete a cada {every}',
    sLogon: 'Ao entrar no Windows', sBoot: 'Ao ligar o PC', sIdle: 'Quando ocioso', sEvent: 'Em um evento do sistema', sRegistration: 'Ao ser registrado',
    sMonthly: 'Mensal', sSession: 'Ao bloquear ou desbloquear', sOther: 'Gatilho personalizado', sNone: 'Só manual', sMore: '+{n}',
    Mon: 'Seg', Tue: 'Ter', Wed: 'Qua', Thu: 'Qui', Fri: 'Sex', Sat: 'Sáb', Sun: 'Dom',
    tomorrow: 'Amanhã', sourceError: 'Não foi possível ler os fluxos: {error}', offline: 'Servidor fora do ar. Tentando de novo…',
  },
};

const LOCALES = { en: 'en-US', pt: 'pt-BR' };
let language = 'en';

export const getLanguage = () => language;
export const nextLanguage = () => (language === 'en' ? 'pt' : 'en');
export function setLanguage(value) {
  language = DICTIONARIES[value] ? value : 'en';
}

export function t(key, vars = {}) {
  const template = DICTIONARIES[language][key] ?? DICTIONARIES.en[key] ?? key;
  return template.replace(/\{(\w+)\}/g, (_, name) => String(vars[name] ?? ''));
}

const locale = () => LOCALES[language];

export function relativeTime(iso) {
  const seconds = Math.round((new Date(iso).getTime() - Date.now()) / 1000);
  const formatter = new Intl.RelativeTimeFormat(locale(), { numeric: 'auto', style: 'short' });
  const abs = Math.abs(seconds);
  if (abs < 60) return formatter.format(seconds, 'second');
  if (abs < 3600) return formatter.format(Math.round(seconds / 60), 'minute');
  if (abs < 86400) return formatter.format(Math.round(seconds / 3600), 'hour');
  return formatter.format(Math.round(seconds / 86400), 'day');
}

export function absoluteTime(iso) {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit', hour12: false });
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return time;
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (date.toDateString() === tomorrow.toDateString()) return `${t('tomorrow')} ${time}`;
  return `${date.toLocaleDateString(locale(), { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

export function elapsed(iso, end) {
  const until = end ? new Date(end).getTime() : Date.now();
  const total = Math.max(0, Math.floor((until - new Date(iso).getTime()) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function minutesLabel(minutes) {
  if (minutes % 1440 === 0) return `${minutes / 1440} d`;
  if (minutes % 60 === 0) return `${minutes / 60} h`;
  return `${minutes} min`;
}

export function describeTrigger(trigger) {
  const time = trigger.time ?? '--:--';
  const repeat = trigger.everyMinutes ? t('sRepeat', { every: minutesLabel(trigger.everyMinutes) }) : '';
  switch (trigger.kind) {
    case 'daily':
      return (trigger.daysInterval > 1 ? t('sDailyN', { n: trigger.daysInterval, time }) : t('sDaily', { time })) + repeat;
    case 'weekly':
      return t('sWeekly', { days: (trigger.daysOfWeek ?? []).map((day) => t(day)).join(', '), time }) + repeat;
    case 'once':
      return t('sOnce', { date: trigger.date ?? '', time });
    case 'interval':
      return t('sInterval', { every: minutesLabel(trigger.everyMinutes), time });
    case 'logon': return t('sLogon');
    case 'boot': return t('sBoot');
    case 'idle': return t('sIdle');
    case 'event': return t('sEvent');
    case 'registration': return t('sRegistration');
    case 'monthly':
    case 'monthlydow': return t('sMonthly');
    case 'sessionstatechange': return t('sSession');
    default: return t('sOther');
  }
}

export function describeSchedule(triggers) {
  if (!triggers.length) return t('sNone');
  const primary = triggers.find((trigger) => trigger.editable) ?? triggers[0];
  const extra = triggers.length > 1 ? ` ${t('sMore', { n: triggers.length - 1 })}` : '';
  return describeTrigger(primary) + extra;
}

export const compactNumber = (value) => new Intl.NumberFormat(locale(), { notation: 'compact', maximumFractionDigits: 1 }).format(value ?? 0);

/** "claude-sonnet-5-5" reads better as "sonnet 5.5". */
export const shortModel = (model) => (model
  ? model.replace(/^claude-/, '').replace(/-\d{8}$/, '').replace(/-(\d+)-(\d+)$/, ' $1.$2').replace(/-(\d+)$/, ' $1')
  : '—');
