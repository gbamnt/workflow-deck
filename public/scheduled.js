// Puts the person's scheduled workflows on the agents board, inside the project they belong to.
const DRIVE_LEVEL = /^([a-z]:)?[\\/][^\\/]+$/i;

const activityOf = (workflow) => {
  if (workflow.status === 'running') return 'running';
  return workflow.enabled ? 'scheduled' : 'idle';
};

const asCard = (workflow) => ({
  id: `w:${workflow.id}`,
  kind: 'task',
  parentId: null,
  activity: activityOf(workflow),
  project: workflow.project,
  projectDir: workflow.projectDir,
  projectAbout: workflow.projectAbout,
  workflow,
});

const normal = (path) => path.replace(/\\/g, '/').toLowerCase();
const isInside = (child, parent) => normal(child).startsWith(`${normal(parent)}/`);

/** A project found inside another one joins it. Folders right under a drive only gather projects. */
export function boardItems(agents, workflows) {
  const items = [...agents, ...workflows.filter((workflow) => workflow.projectDir).map(asCard)];
  const roots = items.filter((item) => item.projectDir && !DRIVE_LEVEL.test(item.projectDir))
    .sort((a, b) => a.projectDir.length - b.projectDir.length);
  return items.map((item) => {
    const outer = item.projectDir && roots.find((root) => isInside(item.projectDir, root.projectDir));
    return outer ? { ...item, project: outer.project, projectDir: outer.projectDir, projectAbout: outer.projectAbout } : item;
  });
}
