import { z } from 'zod';

const path = z.string().trim().min(1);
const query = z.tuple([z.uuid(), z.uuid()]);
const commands = {
  backup: z.tuple([path]).or(z.tuple([])),
  witness: z.tuple([path]).or(z.tuple([])),
  restore: z.tuple([path]).or(z.tuple([])),
  status: z.tuple([]),
  attest: z.tuple([path]),
  'query-payment': query,
  'query-refund': query,
  release: z.tuple([]),
};

export function recoveryCommand(argv: string[]) {
  const [name, ...args] = argv;
  if (!Object.hasOwn(commands, name)) throw new Error('RECOVERY_COMMAND_INVALID');
  const action = name as keyof typeof commands;
  const result = commands[action].safeParse(args);
  if (!result.success) throw new Error('RECOVERY_ARGUMENTS_INVALID');
  return { action, args: result.data };
}

export const commandUsage = Object.keys(commands).map(name => {
  const action = name as keyof typeof commands;
  const args = commands[action] === query
    ? ' <门店UUID> <原付款或退款案件UUID>'
    : action === 'attest' ? ' <核验JSON路径>'
    : commands[action].safeParse(['path']).success ? ' [路径]' : '';
  return 'pnpm recovery ' + action + args;
});
