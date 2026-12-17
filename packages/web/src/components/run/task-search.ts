/** Keep original dependency levels: filtering the input DAG would move downstream tasks. */
export function filterTaskLayers<T extends { id: string; title: string; files: string[]; agent?: string; agentId?: string; roleName?: string; meetingRoleId?: string; deliverables?: Array<{ path: string }> }>(layers: T[][], input: string) {
  const words = input.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return layers.map((layer, index) => ({
    index, tasks: !words.length ? layer : layer.filter(task => {
      const text = [task.title, task.id, task.roleName, task.meetingRoleId, task.agent, task.agentId, ...task.files, ...(task.deliverables ?? []).map(file => file.path)].join(' ').toLocaleLowerCase();
      return words.every(word => text.includes(word));
    }),
  })).filter(layer => layer.tasks.length > 0);
}
