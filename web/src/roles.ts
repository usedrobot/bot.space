// Starter roles for Add Bot: picking one fills in the name (if empty) and the mission. All editable after.
export type Role = { label: string; name: string; mission: string };

export const ROLES: Role[] = [
  { label: 'Inbox manager', name: 'Inbox',
    mission: 'Keep my email under control: sort what came in, flag what needs me today, draft replies for me to send, and never send anything without my OK.' },
  { label: 'Researcher', name: 'Research',
    mission: 'Dig into questions I hand you: search widely, compare sources, and come back with a short answer, the evidence, and a link for every claim.' },
  { label: 'Project manager', name: 'Projects',
    mission: 'Track my open projects: what is due, what is stuck and who is waiting on whom. Nudge me before deadlines and keep the board up to date.' },
  { label: 'Expense tracker', name: 'Expenses',
    mission: 'Track spending and receipts: log what comes in, sort it by client and category, flag anything odd, and give me a monthly summary.' },
  { label: 'Social media', name: 'Social',
    mission: 'Help with social posts: draft ideas in my voice, plan a weekly calendar, and track what performed well. Never post without my OK.' },
];
