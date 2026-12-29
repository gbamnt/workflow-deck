import test from 'node:test';
import assert from 'node:assert/strict';
import { setLanguage, t } from '../public/i18n.js';

const in_ = (language, key) => {
  setLanguage(language);
  return t(key);
};

const TASK_KEYS = ['tabTasks', 'search', 'workflows', 'colName', 'empty', 'loading', 'noSchedules', 'sourceError'];

test('the word for routines is not reused for the tasks of the computer', () => {
  for (const key of TASK_KEYS) {
    assert.doesNotMatch(in_('pt', key), /fluxo/i, `pt ${key}`);
    assert.doesNotMatch(in_('en', key), /workflow/i, `en ${key}`);
  }
});

test('the labels a first-time person sees avoid technical words', () => {
  const keys = ['runAgent', 'provider', 'model', 'tools', 'tokens', 'agentTerminal', 'chooseSkills', 'usedSkills', 'a_mcp', 'noAbout', 'rootFolder', 'teamHint'];
  const jargon = /token|skill|\bmcp\b|terminal|readme|motor|\brodar\b|deduzid/i;
  for (const key of keys) assert.doesNotMatch(in_('pt', key), jargon, `pt ${key}`);
});

test('the actions the agent may take are named by what they do', () => {
  for (const name of ['Read', 'Grep', 'Glob']) {
    for (const language of ['pt', 'en']) {
      const label = in_(language, `tool_${name}`);
      assert.notEqual(label, `tool_${name}`);
      assert.notEqual(label, name);
    }
  }
});

test('every new key exists in both languages', () => {
  for (const key of ['tabFlows', 'skills', 'integrations', 'tool_Read', 'tool_Grep', 'tool_Glob']) {
    assert.notEqual(in_('pt', key), key, `pt ${key}`);
    assert.notEqual(in_('en', key), key, `en ${key}`);
  }
});
