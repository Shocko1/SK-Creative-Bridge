'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {progressClock}=require('../../The bridge/shared/transport.cjs');
test('renew long insert only on new evidence from this run',()=>{
 let now=20000,record={updatedAt:19200,lastSaved:4,lastApplied:8};
 const read=k=>{assert.equal(k,'key');return record};
 const extend=progressClock('key',12000,read,()=>now);
 assert.equal(extend(),true);assert.equal(extend(),false);
 now+=12000;record.updatedAt=20800;assert.ok(extend());
 record.updatedAt=now;record.lastApplied=2;assert.equal(extend(),false);
 record.lastApplied=9;assert.ok(extend());
 now+=15000;record.updatedAt=now-14000;assert.equal(extend(),false);
 record=null;assert.equal(extend(),false);
});
test('an inaccessible native journal never authorizes another send',()=>{
 const check=progressClock({},60000,()=>{throw Error('UNAVAILABLE')});
 assert.equal(check(),false);
});
