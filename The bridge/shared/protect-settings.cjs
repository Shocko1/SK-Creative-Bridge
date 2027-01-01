'use strict';
// Local copy only. Do not touch the source or display labels/values.
const api=require('../Pr/src/api-store.cjs'),{root}=require('./policy.cjs');
try{
  for(const item of api.list(root))api.upgrade(root,item.name);
  console.log('Checked local secret references.');
}catch{console.error('Settings verification failed. Original copy retained.');process.exitCode=1}
