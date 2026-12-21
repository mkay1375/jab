export function syntheticBriefing(board, today) {
  const item = (id, state, detail) => {
    const task = board.tasks.find((t) => t.id === id);
    return {
      id,
      title: task.title,
      project: task.project,
      state,
      detail,
      evidence: task.codexStatus,
      at: state === 'Marked resolved' ? Date.now() - 86400000 : null,
    };
  };
  const open = [
    item(
      'demo-waiting',
      'Waiting for input',
      'Codex needs a decision on the settings layout.',
    ),
    item('demo-complete', 'PR open', 'PR #42 is still open.'),
    item('demo-running', 'Running', 'Codex is updating shortcuts.'),
    item('demo-later', 'On hold', 'No reason recorded.'),
  ];
  return {
    date: today,
    generatedAt: Date.now(),
    instance: 'Codex',
    heading: 'The settings review needs your input',
    lead: 'Decide how settings should open, then review the compact list before merging.',
    warning: '',
    done: [
      item(
        'demo-resolved',
        'Marked resolved',
        'The setup guide was marked resolved.',
      ),
    ],
    open,
    next: [
      {
        ...open[0],
        level: 'Confirmed',
        title: 'Answer the settings question',
        detail: 'Codex is waiting for your input before continuing.',
      },
      {
        ...open[1],
        level: 'Likely',
        title: 'Review the compact list',
        detail: 'PR #42 is open. Check the narrow layout before merging.',
      },
      {
        ...open[3],
        level: 'Suggested',
        title: 'Check the priority of saved filters',
        detail:
          'The reason for the hold is unclear. Confirm the priority before resuming work.',
      },
    ],
  };
}
