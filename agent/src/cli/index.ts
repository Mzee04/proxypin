import { isHash } from 'viem';
import { inspectTags } from '../attribution.ts';
import { publicClient, verifyChain } from '../config.ts';
import { BASELINE, livePin, requireMatchingPin } from '../pins.ts';
import { json, safeError } from '../report.ts';
import { status, withRevokeLock, withWriteLock } from '../state.ts';
import { approveRouter, deploy, deployRouter, routerPlan, setPin } from './direct.ts';
import { newKeys } from './keys.ts';
import { enforceProof, grantSession, pay, prepareSession, revokeSession } from './relay.ts';

const [command, argument] = process.argv.slice(2);

async function main() {
  switch (command) {
    case 'keys:new': return withWriteLock(newKeys);
    case 'status': return console.log(json(await status()));
    case 'pins:show': {
      const rpc = publicClient();
      await verifyChain(rpc);
      const live = await livePin(rpc);
      console.log(json(live));
      requireMatchingPin(BASELINE, live.pin);
      return;
    }
    case 'deploy:plan': return deploy(false);
    case 'deploy:pincheck': return withWriteLock(() => deploy(true));
    case 'pins:set': return withWriteLock(() => setPin('set'));
    case 'pins:clear': return withWriteLock(() => setPin('clear'));
    case 'demo:pin': return withWriteLock(() => setPin('mismatch'));
    case 'session:prepare': return withWriteLock(prepareSession);
    case 'session:plan': return grantSession(false);
    case 'session:grant': return withWriteLock(() => grantSession(true));
    case 'session:revoke': return withRevokeLock(revokeSession);
    case 'router:plan': return routerPlan();
    case 'deploy:router:plan': return deployRouter(false);
    case 'deploy:router': return withWriteLock(() => deployRouter(true));
    case 'router:approve': return withWriteLock(() => approveRouter(false));
    case 'router:revoke-allowance': return withRevokeLock(() => approveRouter(true));
    case 'pay:plan': return pay('plan', argument);
    case 'pay:run': return withWriteLock(() => pay('run', argument));
    case 'demo:mismatch': return withWriteLock(() => pay('mismatch', argument));
    case 'agent:try-after-revoke': return withWriteLock(() => pay('revoked', argument));
    case 'enforce:proof': return enforceProof(argument);
    case 'tags:verify': {
      if (!argument || !isHash(argument)) throw new Error('Pass a transaction hash.');
      const rpc = publicClient();
      await verifyChain(rpc);
      console.log(json({ transactionHash: argument, ...(await inspectTags(rpc, argument)) }));
      return;
    }
    default: throw new Error('Use a ProxyPin command from package.json.');
  }
}

main().catch(error => {
  console.error(safeError(error));
  process.exitCode = 1;
});
