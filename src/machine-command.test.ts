import { afterEach, expect, mock, test } from 'bun:test';
import { machineCommand } from './machine-command';

const PLAN = { memoryGb: 1, vcpus: 2, diskGb: 8 };
const state = (upgrade: object | null = null, organizationId?: string) => ({ plan: PLAN, upgrade, pendingDisk: null, dailyUsd: 0, monthlyUsd: 0, payerId: 'me', ...(organizationId && { organizationId }) });
const TEAMS = [
  { organizationId: 'org1', name: 'Core', ownerId: 'o', ownerEmail: 'boss@x.io', canManage: true, teamProjectIds: ['p1'], members: [{ id: 'm1', email: 'Dev@x.io' }] },
  { organizationId: 'org2', name: 'Other', ownerId: 'o2', ownerEmail: 'other@x.io', canManage: false, members: [{ id: 'm2', email: 'nope@x.io' }] },
];
// Same owner, a second team, one shared member (m1) and one only here (m3).
const SECOND = { organizationId: 'org3', name: 'Sales', ownerId: 'o', ownerEmail: 'boss@x.io', canManage: true, teamProjectIds: ['p3'], members: [{ id: 'm1', email: 'dev@x.io' }, { id: 'm3', email: 'rep@x.io' }] };
// Like VmUpgradeService.state(): the state of the VM asked for; an upgrade on another VM reads as none.
const client = (apiKey: string, upgrade: object | null = null, teams: object[] = TEAMS, vmOrg?: string) => ({
  apiKey,
  getMachineSize: mock(async (scope: { organizationId?: string } = {}) => state(scope.organizationId === vmOrg ? upgrade : null, scope.organizationId)),
  setMachineSize: mock(async (r: object | null) => state(r)),
  proposeMachineSize: mock(async () => ({ messageId: 'm', blockId: 'b', ref: 't:b' })),
  getTeams: mock(async () => teams),
});
const exit = mock((code?: number) => { throw new Error(`exit ${code}`); });
process.exit = exit as any;
process.stderr.write = (() => true) as any;
process.stdout.write = (() => true) as any;
Object.defineProperty(process.stdin, 'isTTY', { value: false });
afterEach(() => { delete process.env.TODOFORAI_TODO_ID; delete process.env.TODOFORAI_PROJECT_ID; });

test('no flags only reads', async () => {
  const api = client('key');
  await machineCommand(api as any, ['machine', 'size'], {});
  expect(api.getMachineSize).toHaveBeenCalledWith({});
  expect(api.setMachineSize).not.toHaveBeenCalled();
});

test('--disk keeps the other dimensions and applies with --yes', async () => {
  const api = client('key', { memoryGb: 4, vcpus: 2, diskGb: 8 });
  await machineCommand(api as any, ['machine', 'size'], { disk: '20', yes: true });
  expect(api.setMachineSize).toHaveBeenCalledWith({ memoryGb: 4, vcpus: 2, diskGb: 20 }, {});
});

test('the plan size clears the upgrade', async () => {
  const api = client('key', { memoryGb: 1, vcpus: 2, diskGb: 20 });
  await machineCommand(api as any, ['machine', 'size'], { plan: true, yes: true });
  expect(api.setMachineSize).toHaveBeenCalledWith(null, {});
});

test('an unsupported size or a non-interactive resize without --yes is refused', async () => {
  await expect(machineCommand(client('key') as any, ['machine', 'size'], { disk: '25', yes: true })).rejects.toThrow('exit 2');
  await expect(machineCommand(client('key') as any, ['machine', 'size'], { memory: '0.5', yes: true })).rejects.toThrow('exit 2');
  const api = client('key');
  await expect(machineCommand(api as any, ['machine', 'size'], { disk: '20' })).rejects.toThrow('exit 2');
  expect(api.setMachineSize).not.toHaveBeenCalled();
});

test('an agent shell only posts an approval card, even with --yes', async () => {
  process.env.TODOFORAI_TODO_ID = 't1';
  const api = client('dst_abc');
  await machineCommand(api as any, ['machine', 'size'], { disk: '20', yes: true, reason: 'disk full' });
  expect(api.setMachineSize).not.toHaveBeenCalled();
  expect(api.proposeMachineSize).toHaveBeenCalledWith('t1', { memoryGb: 1, vcpus: 2, diskGb: 20 }, { reason: 'disk full' });
});

test('--for sizes a member on a workspace the caller manages', async () => {
  const api = client('key');
  await machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io', memory: '4', yes: true });
  expect(api.getMachineSize).toHaveBeenCalledWith({ organizationId: 'org1', userId: 'm1' });
  expect(api.setMachineSize).toHaveBeenCalledWith({ memoryGb: 4, vcpus: 2, diskGb: 8 }, { organizationId: 'org1', userId: 'm1' });
  await expect(machineCommand(client('key') as any, ['machine', 'size'], { for: 'nope@x.io' })).rejects.toThrow('exit 2');
});

test('the same size is a no-op on its own VM, not on the team VM', async () => {
  const up = { memoryGb: 4, vcpus: 2, diskGb: 8 };
  const api = client('key', up);
  await machineCommand(api as any, ['machine', 'size'], { memory: '4', yes: true });
  expect(api.setMachineSize).not.toHaveBeenCalled();
  await machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io', memory: '4', yes: true });
  expect(api.setMachineSize).toHaveBeenCalledWith(up, { organizationId: 'org1', userId: 'm1' });
});

test('an agent shell cannot name a teammate', async () => {
  process.env.TODOFORAI_TODO_ID = 't1';
  const api = client('dst_abc');
  await expect(machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io', disk: '20' })).rejects.toThrow('exit 2');
  await expect(machineCommand(api as any, ['machine', 'size'], { team: 'Core', disk: '20' })).rejects.toThrow('exit 2');
  expect(api.getTeams).not.toHaveBeenCalled();
});

test('a person on two of the owner\'s teams needs --team; a unique one does not', async () => {
  const teams = [...TEAMS, SECOND];
  const api = client('key', null, teams);
  await expect(machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io' })).rejects.toThrow('exit 2');
  expect(api.getMachineSize).not.toHaveBeenCalled();
  await machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io', team: 'sales' });
  expect(api.getMachineSize).toHaveBeenLastCalledWith({ organizationId: 'org3', userId: 'm1' });
  await machineCommand(api as any, ['machine', 'size'], { for: 'rep@x.io' });
  expect(api.getMachineSize).toHaveBeenLastCalledWith({ organizationId: 'org3', userId: 'm3' });
  await expect(machineCommand(client('key', null, teams) as any, ['machine', 'size'], { for: 'rep@x.io', team: 'org1' })).rejects.toThrow('exit 2');
});

test('the current workspace picks the team; a workspace outside both still fails closed', async () => {
  const teams = [...TEAMS, SECOND];
  process.env.TODOFORAI_PROJECT_ID = 'p3';
  const api = client('key', null, teams);
  await machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io' });
  expect(api.getMachineSize).toHaveBeenLastCalledWith({ organizationId: 'org3', userId: 'm1' });
  process.env.TODOFORAI_PROJECT_ID = 'elsewhere';
  await expect(machineCommand(client('key', null, teams) as any, ['machine', 'size'], { for: 'dev@x.io' })).rejects.toThrow('exit 2');
});

test('--team alone sizes the caller\'s own machine on that team; never sends ownerId', async () => {
  const api = client('key', null, [...TEAMS, SECOND]);
  await machineCommand(api as any, ['machine', 'size'], { team: 'Core', memory: '4', yes: true });
  expect(api.setMachineSize).toHaveBeenCalledWith({ memoryGb: 4, vcpus: 2, diskGb: 8 }, { organizationId: 'org1' });
  for (const call of [...api.getMachineSize.mock.calls, ...api.setMachineSize.mock.calls]) expect(JSON.stringify(call)).not.toContain('ownerId');
  await expect(machineCommand(client('key') as any, ['machine', 'size'], { team: 'Other' })).rejects.toThrow('exit 2');
});

test('the same size on another team\'s VM is not a no-op', async () => {
  const up = { memoryGb: 4, vcpus: 2, diskGb: 8 };
  const api = client('key', up, [...TEAMS, SECOND], 'org1');
  await machineCommand(api as any, ['machine', 'size'], { for: 'dev@x.io', team: 'org3', memory: '4', yes: true });
  expect(api.setMachineSize).toHaveBeenCalledWith(up, { organizationId: 'org3', userId: 'm1' });
});
