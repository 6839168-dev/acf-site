import assert from "node:assert/strict";
import {createApprovalOperation} from "../work/approval-operations.js";

const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const button={disabled:false},previouslyDisabled={disabled:true};
let valid=true,confirmation=deferred(),commits=[],refreshes=0;
const run=createApprovalOperation({
 current:()=>valid,controls:()=>[button,previouslyDisabled],
 confirm:()=>confirmation.promise,
 commit:async(...args)=>commits.push(args),
 refresh:async()=>{refreshes++;},
});
// Lock during confirmation, reject overlapping requests, restore only controls owned by the lock.
const first=run("returned","reason");
assert.equal(button.disabled,true);
assert.equal(await run("approved"),false);
confirmation.resolve(false);
assert.equal(await first,false);
assert.equal(button.disabled,false);
assert.equal(previouslyDisabled.disabled,true);
assert.equal(commits.length,0);
confirmation=deferred();
const stale=run("approved");
valid=false;confirmation.resolve(true);
assert.equal(await stale,false);
assert.equal(commits.length,0);
assert.equal(button.disabled,false);
assert.equal(await run("approved"),false);
valid=true;confirmation=deferred();
const good=run("returned","reason");confirmation.resolve(true);
assert.equal(await good,true);
assert.deepEqual(commits,[["returned","reason"]]);
assert.equal(refreshes,1);
assert.equal(run.isCommitted(),true);
assert.equal(button.disabled,true);
assert.equal(await run("approved"),false);

// A failed RPC unlocks retry; a failed post-commit refresh must not rerun the RPC.
let failCommit=true,calls=0;
const secondButton={disabled:false};
const retry=createApprovalOperation({
 current:()=>true,confirm:async()=>true,controls:()=>[secondButton],
 commit:async()=>{calls++;if(failCommit)throw Error("network");},
 refresh:async()=>{throw Error("refresh");}
});
await assert.rejects(retry(),/network/);
assert.equal(secondButton.disabled,false);
failCommit=false;
await assert.rejects(retry(),/refresh/);
assert.equal(secondButton.disabled,true);
assert.equal(retry.isCommitted(),true);
assert.equal(await retry(),false);
assert.equal(calls,2);

// Account changes during a committed RPC suppress refresh without repeating mutation.
valid=true;const writing=deferred();let after=0;
const inFlight=createApprovalOperation({current:()=>valid,confirm:async()=>true,commit:()=>writing.promise,refresh:async()=>{after++;}});
const sent=inFlight();await Promise.resolve();valid=false;writing.resolve();
assert.equal(await sent,true);
assert.equal(after,0);
assert.equal(inFlight.isCommitted(),true);
console.log("Approval operation behaviour passed");
