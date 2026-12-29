export const ERROR_CODES = Object.freeze([
  'internal_error',
  'body_too_large',
  'invalid_json',
  'cross_origin_blocked',
  'invalid_token',
  'unexpected_host',
  'method_not_allowed',
  'unknown_route',
  'not_found',
  'workflow_not_found',
  'workflow_already_running',
  'workflow_not_running',
  'task_read_only',
  'antigravity_read_only',
  'scheduler_windows_only',
  'trigger_not_found',
  'command_not_found',
  'origin_unknown',
  'schedule_invalid',
  'schedule_invalid_kind',
  'schedule_invalid_time',
  'schedule_invalid_date',
  'schedule_past_date',
  'schedule_weekdays_required',
  'schedule_days_range',
  'schedule_minutes_range',
  'schedule_minutes_required',
  'action_invalid_command',
  'action_invalid_args',
  'action_invalid_workdir',
  'action_command_required',
  'agent_not_found',
  'agent_definition_not_found',
  'agent_file_invalid',
  'setup_invalid_lists',
  'setup_tools_escalation',
  'only_claude_resume',
  'only_claude_commands',
  'session_not_found',
  'session_cannot_resume',
  'folder_missing',
  'folder_invalid',
  'folder_unc_refused',
  'folder_local_only',
  'folder_browse_failed',
  'terminal_windows_only',
  'provider_unavailable',
  'model_unknown',
  'prompt_invalid',
  'prompt_required',
  'tools_invalid',
  'skills_too_many',
  'skill_not_found',
  'run_limit_reached',
  'agent_busy',
  'run_not_found',
  'run_timeout',
  'run_start_failed',
  'run_exit_code',
  'gemini_prompt_too_long',
  'gemini_no_answer',
  'codex_error',
  'team_invalid_boss',
  'team_boss_not_found',
  'team_loop',
  'team_not_found',
  'team_no_chief',
  'team_no_members',
  'team_claude_only',
  'team_prefix_invalid',
  'team_members_required',
  'team_undo_empty',
  'team_undo_conflict',
  'agent_name_invalid',
  'agent_name_reserved',
  'agent_already_exists',
  'agent_path_unsafe',
  'agent_frontmatter_multiline',
  'agent_read_only',
  'agent_description_too_long',
  'agent_body_too_long',
  'flow_invalid',
  'flow_name_required',
  'flow_name_too_long',
  'flow_folder_required',
  'flow_folder_too_long',
  'flow_steps_count',
  'flow_triggers_too_many',
  'flow_step_invalid',
  'flow_step_id_invalid',
  'flow_step_order_invalid',
  'flow_step_agent_invalid',
  'flow_step_tools_invalid',
  'flow_step_skills_too_many',
  'flow_step_provider_unknown',
  'flow_step_model_unknown',
  'flow_step_label_too_long',
  'flow_step_prompt_required',
  'flow_step_prompt_too_long',
  'flow_already_running',
  'flow_not_running',
  'flow_running_remove',
  'flow_stopped',
  'dashboard_closed',
  'step_not_finished',
  'step_dependency_failed',
  'chat_not_found',
  'chat_busy',
  'chat_not_running',
  'network_nodes_invalid',
  'network_agent_unknown',
  'network_busy',
  'look_invalid',
  'network_command_unknown',
  'network_command_decided',
  'network_command_disabled',
  'project_not_found',
  'project_name_required',
  'project_folders_required',
  'project_folder_invalid',
  'project_folder_outside',
  'cli_missing',
  'account_unknown',
  'chat_edit_claude_only',
  'chat_edit_folder_refused',
  'chat_edit_block_incomplete',
  'chat_edit_block_too_large',
  'chat_edit_block_binary',
  'chat_edit_path_refused',
  'chat_edit_write_failed',
  'chat_undo_not_found',
  'chat_undo_already',
  'chat_undo_conflict',
  'chat_undo_non_file',
  'chat_undo_unsafe',
]);

export class HttpError extends Error {
  constructor(status, message, code = null, vars = null) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.vars = vars ? { ...vars } : null;
  }
}

export class NotFoundError extends HttpError {
  constructor(message = 'Not found', code = 'not_found', vars = null) {
    super(404, message, code, vars);
  }
}

export class ConflictError extends HttpError {
  constructor(message, code = null, vars = null) {
    super(409, message, code, vars);
  }
}

export class ForbiddenError extends HttpError {
  constructor(message, code = null, vars = null) {
    super(403, message, code, vars);
  }
}

export function errorBody(error, fallbackCode = null) {
  const body = { error: error instanceof Error ? error.message : 'Internal error' };
  const code = typeof error?.code === 'string' && error.code ? error.code : fallbackCode;
  if (code) body.code = code;
  if (error?.vars && typeof error.vars === 'object') body.vars = { ...error.vars };
  return body;
}
