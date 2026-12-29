// Side drawer for editing a team member, adding a member, or creating a new team.
import { h, icon } from './dom.js';
import { formatError } from './errors.js';
import { t } from './i18n.js';

const MODELS = ['inherit', 'opus', 'sonnet', 'haiku', 'fable'];

function modelSelect(value, disabled, onChange) {
  const select = h('select', { disabled, onChange: (event) => onChange(event.target.value) },
    MODELS.map((item) => h('option', { value: item }, item === 'inherit' ? t('agentDefault') : item)));
  select.value = value || 'inherit';
  return select;
}

export function createTeamPanel({ element, scrim, confirm, onSaveMember, onRemoveMember, onAddMember, onCreateTeam }) {
  let state = null;
  let busy = false;
  let errorText = '';

  function close() {
    state = null;
    busy = false;
    errorText = '';
    element.hidden = true;
    scrim.hidden = true;
  }

  scrim.addEventListener('click', close);

  function header(title) {
    return h('div', { class: 'drawer-head' },
      h('h2', { id: 'team-panel-title' }, title),
      h('button', { type: 'button', class: 'btn ghost square', 'aria-label': t('close'), onClick: close }, icon('close')));
  }

  function scopeFields(data, folders) {
    const scopeSel = h('select', {
      disabled: busy,
      onChange: (event) => {
        data.scope = event.target.value;
        render();
      },
    },
    h('option', { value: 'user' }, t('teamScopeUser')),
    h('option', { value: 'project' }, t('teamScopeProject')));
    scopeSel.value = data.scope;

    const folderInput = data.scope === 'project'
      ? h('label', { class: 'field' },
          h('span', {}, t('folderLabel')),
          h('input', {
            type: 'text',
            list: 'team-panel-folders',
            value: data.folder,
            placeholder: t('folderLabel'),
            disabled: busy,
            onInput: (event) => { data.folder = event.target.value; },
          }),
          h('datalist', { id: 'team-panel-folders' }, (folders ?? []).map((f) => h('option', { value: f }))))
      : null;

    return h('div', { class: 'team-form-group' },
      h('label', { class: 'field' }, h('span', {}, t('teamScope')), scopeSel),
      folderInput);
  }

  function renderEdit() {
    const { member, form } = state;
    const ro = Boolean(member.readOnly);
    const descInput = h('input', {
      type: 'text',
      value: form.description,
      maxlength: '500',
      disabled: ro || busy,
      onInput: (event) => { form.description = event.target.value; },
    });
    const bodyArea = h('textarea', {
      rows: '10',
      placeholder: t('teamMemberInstructionsHint'),
      disabled: ro || busy,
      onInput: (event) => { form.body = event.target.value; },
    });
    bodyArea.value = form.body;

    const submit = async (event) => {
      event.preventDefault();
      if (ro || busy) return;
      busy = true;
      errorText = '';
      render();
      try {
        const ok = await onSaveMember(member.name, { description: form.description, model: form.model, body: form.body });
        if (ok !== false) close();
        else { busy = false; render(); }
      } catch (error) {
        errorText = formatError(error);
        busy = false;
        render();
      }
    };

    const remove = async () => {
      if (ro || busy) return;
      if (!(await confirm(t('teamConfirmRemoveMember', { name: member.name })))) return;
      busy = true;
      errorText = '';
      render();
      try {
        const ok = await onRemoveMember(member.name);
        if (ok !== false) close();
        else { busy = false; render(); }
      } catch (error) {
        errorText = formatError(error);
        busy = false;
        render();
      }
    };

    element.replaceChildren(
      header(t('teamEditTitle', { name: member.name })),
      h('form', { class: 'drawer-body team-form', onSubmit: submit },
        ro ? h('p', { class: 'banner' }, t('teamPluginNote')) : h('p', { class: 'muted team-form-note' }, t('teamToolsNote')),
        h('label', { class: 'field' }, h('span', {}, t('description')), descInput),
        h('label', { class: 'field' }, h('span', {}, t('model')), modelSelect(form.model, ro || busy, (val) => { form.model = val; })),
        h('label', { class: 'field' }, h('span', {}, t('teamMemberInstructions')), bodyArea),
        errorText ? h('p', { class: 'form-error' }, errorText) : null,
        !ro ? h('div', { class: 'editor-actions team-drawer-actions' },
          h('button', { type: 'button', class: 'btn danger', disabled: busy, onClick: remove }, icon('trash'), t('teamRemoveMember')),
          h('div', { class: 'team-drawer-right' },
            h('button', { type: 'button', class: 'btn ghost', disabled: busy, onClick: close }, t('cancel')),
            h('button', { type: 'submit', class: 'btn primary', disabled: busy }, t('save')))) : null));
  }

  function renderAdd() {
    const { form, folders, teamId } = state;
    const nameInput = h('input', {
      type: 'text',
      value: form.name,
      placeholder: teamId ? `${teamId}-revisor` : 'meu-assistente',
      disabled: busy,
      onInput: (event) => { form.name = event.target.value; },
    });
    const descInput = h('input', {
      type: 'text',
      value: form.description,
      maxlength: '500',
      disabled: busy,
      onInput: (event) => { form.description = event.target.value; },
    });
    const bodyArea = h('textarea', {
      rows: '8',
      placeholder: t('teamMemberInstructionsHint'),
      disabled: busy,
      onInput: (event) => { form.body = event.target.value; },
    });
    bodyArea.value = form.body;

    const submit = async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      errorText = '';
      render();
      try {
        const ok = await onAddMember({
          teamId,
          scope: form.scope,
          folder: form.folder,
          name: form.name.trim(),
          description: form.description,
          model: form.model,
          body: form.body,
        });
        if (ok !== false) close();
        else { busy = false; render(); }
      } catch (error) {
        errorText = formatError(error);
        busy = false;
        render();
      }
    };

    element.replaceChildren(
      header(t('teamAddTitle')),
      h('form', { class: 'drawer-body team-form', onSubmit: submit },
        h('p', { class: 'muted team-form-note' }, t('teamToolsNote')),
        scopeFields(form, folders),
        h('label', { class: 'field' },
          h('span', {}, teamId ? `${t('teamMemberSuffix')} (${teamId}-…)` : t('teamMemberName')),
          nameInput),
        h('label', { class: 'field' }, h('span', {}, t('description')), descInput),
        h('label', { class: 'field' }, h('span', {}, t('model')), modelSelect(form.model, busy, (val) => { form.model = val; })),
        h('label', { class: 'field' }, h('span', {}, t('teamMemberInstructions')), bodyArea),
        errorText ? h('p', { class: 'form-error' }, errorText) : null,
        h('div', { class: 'editor-actions' },
          h('button', { type: 'button', class: 'btn ghost', disabled: busy, onClick: close }, t('cancel')),
          h('button', { type: 'submit', class: 'btn primary', disabled: busy }, t('save')))));
  }

  function renderCreateTeam() {
    const { form, folders } = state;

    const memberRow = (item, idx) => {
      const suf = h('input', {
        type: 'text',
        value: item.suffix,
        placeholder: idx === 0 ? 'dev' : 'revisor',
        disabled: busy,
        onInput: (event) => { item.suffix = event.target.value; },
      });
      const desc = h('input', {
        type: 'text',
        value: item.description,
        placeholder: t('description'),
        maxlength: '500',
        disabled: busy,
        onInput: (event) => { item.description = event.target.value; },
      });
      const body = h('textarea', {
        rows: '3',
        placeholder: t('teamMemberInstructionsHint'),
        disabled: busy,
        onInput: (event) => { item.body = event.target.value; },
      });
      body.value = item.body;

      return h('div', { class: 'team-member-box' },
        h('div', { class: 'team-member-box-head' },
          h('strong', {}, `${t('teamMembersSection')} ${idx + 1}`),
          form.members.length > 1
            ? h('button', {
                type: 'button',
                class: 'btn ghost sm danger-text',
                disabled: busy,
                onClick: () => { form.members.splice(idx, 1); render(); },
              }, t('teamRemoveRow'))
            : null),
        h('div', { class: 'team-form-row' },
          h('label', { class: 'field' }, h('span', {}, t('teamMemberSuffix')), suf),
          h('label', { class: 'field' }, h('span', {}, t('model')), modelSelect(item.model, busy, (val) => { item.model = val; }))),
        h('label', { class: 'field' }, h('span', {}, t('description')), desc),
        h('label', { class: 'field' }, h('span', {}, t('teamMemberInstructions')), body));
    };

    const chiefSuffix = h('input', {
      type: 'text',
      value: form.chief.suffix,
      placeholder: 'chefe',
      disabled: busy,
      onInput: (event) => { form.chief.suffix = event.target.value; },
    });
    const chiefDesc = h('input', {
      type: 'text',
      value: form.chief.description,
      maxlength: '500',
      disabled: busy,
      onInput: (event) => { form.chief.description = event.target.value; },
    });
    const chiefBody = h('textarea', {
      rows: '3',
      placeholder: t('teamMemberInstructionsHint'),
      disabled: busy,
      onInput: (event) => { form.chief.body = event.target.value; },
    });
    chiefBody.value = form.chief.body;

    const submit = async (event) => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      errorText = '';
      render();
      try {
        const ok = await onCreateTeam({
          prefix: form.prefix.trim(),
          scope: form.scope,
          folder: form.folder,
          chief: form.chief,
          members: form.members,
        });
        if (ok !== false) close();
        else { busy = false; render(); }
      } catch (error) {
        errorText = formatError(error);
        busy = false;
        render();
      }
    };

    element.replaceChildren(
      header(t('teamNewTitle')),
      h('form', { class: 'drawer-body team-form', onSubmit: submit },
        h('p', { class: 'muted team-form-note' }, t('teamToolsNote')),
        h('label', { class: 'field' },
          h('span', {}, t('teamPrefix')),
          h('input', {
            type: 'text',
            value: form.prefix,
            placeholder: 'ops',
            disabled: busy,
            onInput: (event) => { form.prefix = event.target.value; },
          }),
          h('small', { class: 'muted' }, t('teamPrefixHint'))),
        scopeFields(form, folders),
        h('div', { class: 'team-member-box' },
          h('div', { class: 'team-member-box-head' }, h('strong', {}, t('teamChiefSection'))),
          h('div', { class: 'team-form-row' },
            h('label', { class: 'field' }, h('span', {}, t('teamMemberSuffix')), chiefSuffix),
            h('label', { class: 'field' }, h('span', {}, t('model')), modelSelect(form.chief.model, busy, (val) => { form.chief.model = val; }))),
          h('label', { class: 'field' }, h('span', {}, t('description')), chiefDesc),
          h('label', { class: 'field' }, h('span', {}, t('teamMemberInstructions')), chiefBody)),
        ...form.members.map(memberRow),
        h('button', {
          type: 'button',
          class: 'btn ghost sm',
          disabled: busy,
          onClick: () => {
            form.members.push({ suffix: '', description: '', model: 'sonnet', body: '' });
            render();
          },
        }, icon('plus'), t('teamAddRow')),
        errorText ? h('p', { class: 'form-error' }, errorText) : null,
        h('div', { class: 'editor-actions' },
          h('button', { type: 'button', class: 'btn ghost', disabled: busy, onClick: close }, t('cancel')),
          h('button', { type: 'submit', class: 'btn primary', disabled: busy }, t('save')))));
  }

  function render() {
    if (!state) return;
    if (state.mode === 'edit') renderEdit();
    else if (state.mode === 'add') renderAdd();
    else if (state.mode === 'create') renderCreateTeam();
  }

  return {
    isOpen: () => Boolean(state),
    close,
    render,
    openEdit(member) {
      errorText = '';
      busy = false;
      state = {
        mode: 'edit',
        member,
        form: { description: member.description || '', model: member.model || 'inherit', body: member.body || '' },
      };
      element.hidden = false;
      scrim.hidden = false;
      render();
    },
    openAdd(teamId = '', folders = []) {
      errorText = '';
      busy = false;
      state = {
        mode: 'add',
        teamId,
        folders,
        form: { scope: 'user', folder: folders[0] ?? '', name: '', description: '', model: 'sonnet', body: '' },
      };
      element.hidden = false;
      scrim.hidden = false;
      render();
    },
    openCreateTeam(folders = []) {
      errorText = '';
      busy = false;
      state = {
        mode: 'create',
        folders,
        form: {
          prefix: '',
          scope: 'user',
          folder: folders[0] ?? '',
          chief: { suffix: 'chefe', description: '', model: 'opus', body: '' },
          members: [
            { suffix: 'especialista', description: '', model: 'sonnet', body: '' },
            { suffix: 'revisor', description: '', model: 'haiku', body: '' },
          ],
        },
      };
      element.hidden = false;
      scrim.hidden = false;
      render();
    },
  };
}
