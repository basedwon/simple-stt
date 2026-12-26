// lib/storage/switch-workspace.js

async function switchWorkspaceStorage({ workspace, target, select,
  workspaceId = 'default', preserveUnsaved }) {
  workspace.flushEdit()
  await workspace.save()
  if (workspace.state.persistence?.status === 'error' &&
      preserveUnsaved?.() !== true) {
    throw Object.assign(new Error(
      'Current workspace is unsaved; export it before switching'),
    { code: 'workspace-unsaved' })
  }
  const revision = workspace.state.revision
  const cursor = {}
  const saved = await target.load(workspaceId, { cursor })
  if (workspace.state.revision !== revision) {
    throw new Error('Workspace changed while storage was loading')
  }
  const incoming = saved || { version: 1, state: {} }
  if (!workspace.canHydrate(incoming)) {
    throw new Error('Selected storage contains an unsupported workspace')
  }
  select()
  workspace.hydrate(incoming, { force: true, cursor })
}

export { switchWorkspaceStorage }
